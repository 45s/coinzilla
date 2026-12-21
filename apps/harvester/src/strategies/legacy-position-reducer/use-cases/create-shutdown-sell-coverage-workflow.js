import { compareDecimal, subtractDecimal, toResult } from "@coinzilla/utils"
import { StrategyId } from "../../../shared/domain/strategy-ids.js"

const TERMINAL_ORDER_STATUSES = new Set([
  "FILLED",
  "CANCELED",
  "EXPIRED",
  "REJECTED",
])

function getActiveLprRecoverySells({ snapshot, symbol } = {}) {
  return (snapshot?.activeOrders ?? []).filter((order) =>
    order.side === "SELL" &&
    order.market?.symbol === symbol &&
    !TERMINAL_ORDER_STATUSES.has(order.status) &&
    order.ownership?.strategyId === StrategyId.LEGACY_POSITION_REDUCER &&
    order.ownership?.purpose === "RECOVERY_SELL")
}

function getLprShutdownOrderRegistry({ dependencies, state } = {}) {
  return state?.registry ??
    state?.orderRegistry ??
    dependencies?.initialState?.registry ??
    dependencies?.initialState?.orderRegistry
}

function getRegisteredActiveLprSellOrders({ dependencies, state, symbol } = {}) {
  const registry = getLprShutdownOrderRegistry({
    dependencies,
    state,
  })
  if (!Array.isArray(registry?.orders)) {
    return null
  }
  return registry.orders.filter((order) => {
    if (order.side !== "SELL" ||
        order.market?.symbol !== symbol ||
        TERMINAL_ORDER_STATUSES.has(order.status)) {
      return false
    }
    const ownership = registry.getOwnership?.({
      clientOrderId: order.clientOrderId,
      brokerOrderId: order.brokerOrderId,
    }) ?? order.ownership
    return ownership?.strategyId === StrategyId.LEGACY_POSITION_REDUCER
  })
}


function createCoverageFailure({ symbol, code, message, cause } = {}) {
  const error = Object.assign(new Error(message), {
    code,
    symbol,
    ...(cause ? { cause } : {}),
  })
  return toResult({ error })
}

function getRemainingSellQuantity({ order } = {}) {
  const originalQuantity = order.originalQuantity?.amount ?? order.quantity?.amount
  if (typeof originalQuantity !== "string") {
    return undefined
  }
  return subtractDecimal({
    left: originalQuantity,
    right: order.executedQuantity?.amount ?? "0",
  })
}

function hasActiveSellOrderIdentity({ order } = {}) {
  return Boolean(order?.brokerOrderId) &&
    ["OPEN", "PARTIALLY_FILLED"].includes(order.status)
}

function hasRecoverySellOwnership({ ownership } = {}) {
  return ownership?.strategyId === StrategyId.LEGACY_POSITION_REDUCER &&
    ownership?.purpose === "RECOVERY_SELL" &&
    Boolean(ownership.positionId) &&
    Boolean(ownership.cycleId)
}

function hasCanonicalSellOrderIntent({ orderIntent } = {}) {
  return typeof orderIntent?.quantity === "string" &&
    typeof orderIntent.price === "string" &&
    typeof orderIntent.type === "string"
}

function hasValidSellPlanIdentity({ order, ownership, sellDecision } = {}) {
  const { orderIntent } = sellDecision ?? {}
  return sellDecision?.decision?.outcome === "SUBMIT" &&
    hasActiveSellOrderIdentity({ order }) &&
    hasRecoverySellOwnership({ ownership }) &&
    hasCanonicalSellOrderIntent({ orderIntent })
}

function hasExactSellQuantity({ order, orderIntent } = {}) {
  const remainingQuantity = getRemainingSellQuantity({ order })
  return remainingQuantity !== undefined &&
    compareDecimal({
      left: remainingQuantity,
      right: orderIntent.quantity,
    }) === 0
}

function meetsRequiredSellPrice({ order, orderIntent } = {}) {
  const sellPrice = order.limitPrice?.amount ?? order.price?.amount
  return typeof sellPrice === "string" &&
    compareDecimal({
      left: sellPrice,
      right: orderIntent.price,
    }) >= 0
}

function matchesSellOwnership({ snapshot, ownership } = {}) {
  return snapshot?.recoveryPosition?.positionId === ownership.positionId &&
    snapshot?.cycleState?.positionId === ownership.positionId &&
    snapshot?.cycleState?.cycleId === ownership.cycleId
}

function isSellPlanCovered({ order, ownership, sellDecision, snapshot } = {}) {
  if (!hasValidSellPlanIdentity({
    order,
    ownership,
    sellDecision,
  })) {
    return false
  }
  const { orderIntent } = sellDecision
  return hasExactSellQuantity({
    order,
    orderIntent,
  }) && meetsRequiredSellPrice({
    order,
    orderIntent,
  }) && order.type === orderIntent.type && matchesSellOwnership({
    snapshot,
    ownership,
  })
}

function createInventoryFailure({ symbol, code, message } = {}) {
  return {
    error: createCoverageFailure({
      symbol,
      code,
      message,
    }),
  }
}

function getRefreshedLprCoverageInventory({ snapshot, symbol } = {}) {
  const activeSells = getActiveLprRecoverySells({
    snapshot,
    symbol,
  })
  const quantity = snapshot?.recoveryPosition?.quantity ?? "0"
  if (compareDecimal({
    left: quantity,
    right: "0",
  }) <= 0) {
    return activeSells.length === 0
      ? { noRecoveryRequired: true }
      : createInventoryFailure({
        symbol,
        code: "LEGACY_POSITION_REDUCER_SHUTDOWN_SELL_WITHOUT_POSITION",
        message: "An active LPR Recovery SELL has no remaining LPR Position to cover",
      })
  }
  if (activeSells.length !== 1) {
    return createInventoryFailure({
      symbol,
      code: "LEGACY_POSITION_REDUCER_SHUTDOWN_SELL_COVERAGE_UNVERIFIED",
      message: `LPR Position requires exactly one active Recovery SELL; found ${activeSells.length}`,
    })
  }
  const [order] = activeSells
  const { ownership } = order
  if (!ownership?.positionId ||
      !ownership?.cycleId ||
      !matchesSellOwnership({
        snapshot,
        ownership,
      })) {
    return createInventoryFailure({
      symbol,
      code: "LEGACY_POSITION_REDUCER_SHUTDOWN_SELL_OWNERSHIP_UNVERIFIED",
      message: "The active LPR Recovery SELL is not owned by the refreshed Position and cycle",
    })
  }
  return {
    order,
    ownership,
  }
}

function isSuccessfulAccountSnapshotRefresh(result) {
  if (result?.ok === false) {
    return false
  }
  return result?.ok === true ||
    (Array.isArray(result?.balances) &&
      typeof result.sourceTime === "number" &&
      Number.isFinite(result.sourceTime))
}

async function reconcileLprRecoverySellsForShutdown({ dependencies, symbol } = {}) {
  if (typeof dependencies.reconcileOwnedOrders !== "function") {
    return createCoverageFailure({
      symbol,
      code: "LEGACY_POSITION_REDUCER_SHUTDOWN_ORDER_RECONCILIATION_UNAVAILABLE",
      message: "LPR shutdown requires canonical recovery-mode order reconciliation before SELL coverage proof",
    })
  }
  try {
    const result = await dependencies.reconcileOwnedOrders({
      strategyId: StrategyId.LEGACY_POSITION_REDUCER,
      symbol,
      activeOnly: true,
      recoveryMode: true,
    })
    return result?.ok === true
      ? undefined
      : createCoverageFailure({
        symbol,
        code: "LEGACY_POSITION_REDUCER_SHUTDOWN_ORDER_RECONCILIATION_FAILED",
        message: "LPR shutdown could not reconcile its active orders in recovery mode",
        cause: result?.errors?.[0] ?? result?.failure?.error,
      })
  } catch (error) {
    return createCoverageFailure({
      symbol,
      code: "LEGACY_POSITION_REDUCER_SHUTDOWN_ORDER_RECONCILIATION_FAILED",
      message: "LPR shutdown could not reconcile its active orders in recovery mode",
      cause: error,
    })
  }
}

async function refreshLprShutdownAccount({ dependencies, symbol } = {}) {
  if (typeof dependencies.refreshAccountSnapshot !== "function") {
    return createCoverageFailure({
      symbol,
      code: "LEGACY_POSITION_REDUCER_SHUTDOWN_ACCOUNT_REFRESH_UNAVAILABLE",
      message: "LPR shutdown requires a canonical account refresh before checking resting Recovery SELL ownership",
    })
  }
  const result = await dependencies.refreshAccountSnapshot({
    reason: "SHUTDOWN_RECOVERY_SELL_COVERAGE",
  })
  return isSuccessfulAccountSnapshotRefresh(result)
    ? undefined
    : createCoverageFailure({
      symbol,
      code: "LEGACY_POSITION_REDUCER_SHUTDOWN_ACCOUNT_REFRESH_FAILED",
      message: "LPR shutdown could not refresh canonical account state before SELL coverage proof",
      cause: result?.errors?.[0],
    })
}

function createNoRecoveryRequiredResult({ symbol } = {}) {
  return toResult({
    data: {
      symbol,
      covered: true,
      noRecoveryRequired: true,
      activeSellCount: 0,
    },
  })
}

function createNoActiveRecoverySellResult({ symbol } = {}) {
  return toResult({
    data: {
      symbol,
      covered: true,
      noActiveRecoverySell: true,
      activeSellCount: 0,
    },
  })
}

function auditRefreshedLprSellPlan({ symbol, inventory, snapshot, sellDecision } = {}) {
  if (!isSellPlanCovered({
    order: inventory.order,
    ownership: inventory.ownership,
    sellDecision,
    snapshot,
  })) {
    return createCoverageFailure({
      symbol,
      code: "LEGACY_POSITION_REDUCER_SHUTDOWN_SELL_COVERAGE_UNVERIFIED",
      message: "The active LPR Recovery SELL does not match the refreshed position's canonical SELL plan",
    })
  }
  return toResult({
    data: {
      symbol,
      covered: true,
      activeSellCount: 1,
      clientOrderId: inventory.order.clientOrderId,
      brokerOrderId: inventory.order.brokerOrderId,
      positionId: inventory.ownership.positionId,
      cycleId: inventory.ownership.cycleId,
    },
  })
}

function getLprShutdownMarketMetadata({ dependencies, symbol } = {}) {
  const metadata = dependencies.getLegacyPositionReducerMarketMetadata?.({ symbol }) ??
    dependencies.getCurrentMarketMetadata?.({ symbol })
  return metadata?.market?.id
    ? { data: metadata }
    : {
      error: createCoverageFailure({
        symbol,
        code: "LEGACY_POSITION_REDUCER_SHUTDOWN_MARKET_UNAVAILABLE",
        message: "LPR shutdown cannot verify SELL coverage without canonical market metadata",
      }),
    }
}

function hasCanonicalLprCoverageSnapshot(snapshot) {
  const cycleState = snapshot?.cycleState
  const recoveryPosition = snapshot?.recoveryPosition
  return Array.isArray(snapshot?.activeOrders) &&
    typeof cycleState?.positionId === "string" &&
    typeof cycleState.cycleId === "string" &&
    (!recoveryPosition ||
      (typeof recoveryPosition.positionId === "string" &&
        typeof recoveryPosition.quantity === "string"))
}

async function getLprShutdownSellPlanResult({ dependencies, state, symbol } = {}) {
  if (typeof dependencies.getLegacyPositionReducerSellPlan !== "function") {
    return {
      error: createCoverageFailure({
        symbol,
        code: "LEGACY_POSITION_REDUCER_SHUTDOWN_SELL_PLAN_UNAVAILABLE",
        message: "LPR shutdown requires the canonical Recovery SELL planner when a resting LPR SELL must be preserved",
      }),
    }
  }
  const result = await dependencies.getLegacyPositionReducerSellPlan({
    state,
    symbol,
    isStopping: () => true,
    hasBlockingOpenOrdersForSymbol: () => false,
  })
  return result?.ok === true && hasCanonicalLprCoverageSnapshot(result.data?.snapshot)
    ? { data: result.data }
    : {
      error: createCoverageFailure({
        symbol,
        code: "LEGACY_POSITION_REDUCER_SHUTDOWN_SELL_PLAN_UNVERIFIED",
        message: "LPR shutdown could not produce a canonical Recovery SELL plan and refreshed position snapshot",
        cause: result?.errors?.[0],
      }),
    }
}

function getUnscopedLprSellFailure({
  dependencies,
  state,
  symbol,
  registeredActiveSells,
} = {}) {
  const registry = getLprShutdownOrderRegistry({
    dependencies,
    state,
  })
  if (!Array.isArray(registeredActiveSells) || !registry) {
    return createCoverageFailure({
      symbol,
      code: "LEGACY_POSITION_REDUCER_SHUTDOWN_ORDER_REGISTRY_UNAVAILABLE",
      message: "LPR shutdown cannot prove resting Recovery SELL ownership without the canonical order registry",
    })
  }
  const unscopedSell = registeredActiveSells.find((order) => {
    const ownership = registry.getOwnership?.({
      clientOrderId: order.clientOrderId,
      brokerOrderId: order.brokerOrderId,
    }) ?? order.ownership
    return ownership?.purpose !== "RECOVERY_SELL"
  })
  return unscopedSell
    ? createCoverageFailure({
      symbol,
      code: "LEGACY_POSITION_REDUCER_SHUTDOWN_SELL_OWNERSHIP_UNVERIFIED",
      message: "An active LPR SELL without explicit Recovery SELL ownership cannot be preserved during shutdown",
    })
    : undefined
}

async function buildRefreshedLprSellPlanAudit({ dependencies, state, symbol } = {}) {
  const planResult = await getLprShutdownSellPlanResult({
    dependencies,
    state,
    symbol,
  })
  if (planResult.error) {
    return planResult.error
  }
  const { snapshot, sellDecision } = planResult.data
  const inventory = getRefreshedLprCoverageInventory({
    snapshot,
    symbol,
  })
  if (inventory.error) {
    return inventory.error
  }
  if (inventory.noRecoveryRequired) {
    return createNoRecoveryRequiredResult({ symbol })
  }
  return auditRefreshedLprSellPlan({
    symbol,
    inventory,
    snapshot,
    sellDecision,
  })
}

async function auditLegacyPositionReducerSellCoverageForSymbol({
  dependencies,
  state,
  symbol,
  runTransition,
} = {}) {
  const marketResult = getLprShutdownMarketMetadata({
    dependencies,
    symbol,
  })
  if (marketResult.error) {
    return marketResult.error
  }
  const reconciliationFailure = await reconcileLprRecoverySellsForShutdown({
    dependencies,
    symbol,
  })
  if (reconciliationFailure) {
    return reconciliationFailure
  }
  const refreshFailure = await refreshLprShutdownAccount({
    dependencies,
    symbol,
  })
  if (refreshFailure) {
    return refreshFailure
  }
  // Only a resting LPR SELL needs a canonical sell-plan proof. Positions with
  // no active SELL remain in the account and can be managed by the next run.
  const registeredActiveSells = getRegisteredActiveLprSellOrders({
    dependencies,
    state,
    symbol,
  })
  const ownershipFailure = getUnscopedLprSellFailure({
    dependencies,
    state,
    symbol,
    registeredActiveSells,
  })
  if (ownershipFailure) {
    return ownershipFailure
  }
  if (registeredActiveSells.length === 0) {
    return createNoActiveRecoverySellResult({ symbol })
  }
  const auditSnapshot = () => buildRefreshedLprSellPlanAudit({
    dependencies,
    state,
    symbol,
  })
  return typeof runTransition === "function"
    ? runTransition({ task: auditSnapshot })
    : auditSnapshot()
}

function createLprShutdownSellCoverageResult({ symbols, results } = {}) {
  const errors = []
  for (const [symbol, result] of results) {
    if (result?.ok === true && result.data?.covered === true) {
      continue
    }
    if (result?.errors?.length > 0) {
      errors.push(...result.errors)
      continue
    }
    errors.push(new Error(`LPR shutdown SELL coverage was not proven for ${symbol}`))
  }
  if (errors.length > 0) {
    return {
      ok: false,
      category: "ACCOUNTING_INTEGRITY",
      stage: "LEGACY_POSITION_REDUCER_SHUTDOWN_SELL_COVERAGE",
      retryable: true,
      errors,
      data: {
        symbols: symbols.map((symbol) => ({
          symbol,
          ...(results.get(symbol)?.data ?? {}),
          covered: results.get(symbol)?.ok === true &&
            results.get(symbol)?.data?.covered === true,
        })),
      },
    }
  }
  return toResult({
    data: {
      covered: true,
      symbols: symbols.map((symbol) => ({
        symbol,
        ...(results.get(symbol)?.data ?? {}),
        covered: true,
      })),
    },
  })
}

function createLprShutdownSellCoverageAudit({ dependencies } = {}) {
  return async ({
    state,
    symbols = [],
    runTransition,
    reconcileOwnedOrders,
  } = {}) => {
    const auditDependencies = {
      ...dependencies,
      reconcileOwnedOrders: reconcileOwnedOrders ?? dependencies.reconcileOwnedOrders,
    }
    const results = new Map()
    for (const symbol of symbols) {
      const result = await auditLegacyPositionReducerSellCoverageForSymbol({
        dependencies: auditDependencies,
        state,
        symbol,
        runTransition,
      })
      results.set(symbol, result)
    }
    return createLprShutdownSellCoverageResult({
      symbols,
      results,
    })
  }
}

export function createLegacyPositionReducerShutdownSellCoverageWorkflow({
  dependencies = {},
} = {}) {
  return Object.freeze({
    audit: createLprShutdownSellCoverageAudit({ dependencies }),
  })
}
