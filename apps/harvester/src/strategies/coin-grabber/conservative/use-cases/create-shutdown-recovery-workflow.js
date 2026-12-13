import { addDecimal, compareDecimal, maxDecimal, subtractDecimal, toResult } from "@coinzilla/utils"
import { normalizeStrategyId, StrategyId } from "../../../../shared/domain/strategy-ids.js"
import { failureResult } from "../../../../use-cases/recovery-failure.js"

function shutdownRecoveryError({ code, message } = {}) {
  return Object.assign(new Error(message), { code })
}

function getShutdownRecoveryMetadata({ dependencies, symbol } = {}) {
  try {
    return dependencies.getCurrentMarketMetadata({ symbol })
  } catch {
    return undefined
  }
}

function getShutdownRecoveryOrders({ dependencies, symbol, portfolio } = {}) {
  const activeOrdersForSymbol = dependencies.state.registry.orders.filter((order) =>
    order.market.symbol === symbol &&
    ["PENDING", "OPEN", "PARTIALLY_FILLED", "UNKNOWN"].includes(order.status))
  return {
    activeSellsForSymbol: activeOrdersForSymbol.filter((order) => order.side === "SELL"),
    positionBySymbol: portfolio.getPosition({ strategyId: StrategyId.COIN_GRABBER,
      symbol }),
  }
}

function inventoryWithoutMarketMetadata({
  dependencies,
  symbol,
  portfolio,
  metadata,
  positionBySymbol,
  activeSells,
} = {}) {
  const marketEnabled = dependencies.pairs[symbol]?.enabled === true
  return {
    symbol,
    portfolio,
    metadata,
    position: positionBySymbol,
    activeSells,
    errorReason: positionBySymbol || activeSells.length > 0 || marketEnabled
      ? "MARKET_METADATA_UNAVAILABLE"
      : null,
    noRecoveryRequired: !positionBySymbol && activeSells.length === 0 && !marketEnabled,
  }
}

function sumRemainingSellQuantity({ orders } = {}) {
  let total = "0"
  for (const order of orders) {
    total = addDecimal({
      left: total,
      right: order.remainingQuantity.amount,
    })
  }
  return total
}

function createShutdownRecoveryInventorySummary({
  symbol,
  position,
  recoveryLedger,
  activeSells,
  keepQuantity,
}) {
  const activeQuantity = position?.quantity.amount ?? "0"
  const sellableQuantity = maxDecimal({
    left: "0",
    right: subtractDecimal({
      left: activeQuantity,
      right: keepQuantity,
    }),
  })
  // Position.spent is authoritative accumulated BUY cost, including actual commissions.
  // RecoveryLedger.buyCost is only a consistency mirror; the ledger contributes confirmed net SELL proceeds.
  const recoveryCost = position?.spent.amount ?? "0"
  const outstandingRecoveryAmount = maxDecimal({
    left: "0",
    right: subtractDecimal({
      left: recoveryCost,
      right: recoveryLedger?.netSellProceeds ?? "0",
    }),
  })
  const committedQuantity = sumRemainingSellQuantity({
    orders: activeSells,
  })
  const common = {
    symbol,
    activeQuantity,
    keepQuantity,
    sellableQuantity,
    outstandingRecoveryAmount,
    activeSellCount: activeSells.length,
    committedQuantity,
  }
  // A recovery SELL is only required while inventory remains above keepQuantity.
  // An outstanding cost balance cannot justify selling the retained keep quantity.
  return {
    common,
    requiresSell: compareDecimal({
      left: sellableQuantity,
      right: "0",
    }) > 0,
  }
}

function buildShutdownRecoveryInventory({
  dependencies,
  symbol,
  portfolio,
  metadata,
  positionBySymbol,
} = {}) {
  const { state, getRecoveryLedger, pairs } = dependencies
  const position = portfolio.getPosition({
    strategyId: StrategyId.COIN_GRABBER,
    marketId: metadata.market.id,
  }) ?? positionBySymbol
  const recoveryLedger = getRecoveryLedger({
    marketId: metadata.market.id,
  })
  const activeSells = state.registry.getActiveOrders({
    marketId: metadata.market.id,
  }).filter((order) => order.side === "SELL")
  if (!position && activeSells.length === 0) {
    return {
      symbol,
      metadata,
      portfolio,
      position: null,
      recoveryLedger,
      activeSells,
      noRecoveryRequired: true,
    }
  }
  if (position && pairs[symbol].keepQuantity === undefined) {
    return {
      symbol,
      metadata,
      portfolio,
      position,
      recoveryLedger,
      activeSells,
      errorReason: "KEEP_QUANTITY_UNAVAILABLE",
    }
  }
  const summary = createShutdownRecoveryInventorySummary({
    symbol,
    position,
    recoveryLedger,
    activeSells,
    keepQuantity: String(pairs[symbol].keepQuantity ?? "0"),
  })
  return {
    symbol,
    metadata,
    portfolio,
    position,
    recoveryLedger,
    activeSells,
    ...summary,
    noRecoveryRequired: !summary.requiresSell && activeSells.length === 0,
  }
}

function getShutdownRecoveryInventory({ dependencies, symbol } = {}) {
  const metadata = getShutdownRecoveryMetadata({ dependencies,
    symbol })
  const portfolio = dependencies.getPortfolio()
  const { activeSellsForSymbol, positionBySymbol } = getShutdownRecoveryOrders({ dependencies,
    symbol,
    portfolio,
  })
  if (!metadata?.market) {
    return inventoryWithoutMarketMetadata({ dependencies,
      symbol,
      portfolio,
      metadata,
      positionBySymbol,
      activeSells: activeSellsForSymbol,
    })
  }
  return buildShutdownRecoveryInventory({ dependencies,
    symbol,
    portfolio,
    metadata,
    positionBySymbol,
  })
}

function getShutdownRecoverySellPlan({ dependencies, symbol, inventory } = {}) {
  const { state, strategyPolicy, pairs, settings } = dependencies
  const marketPrice = state.prices.get(symbol)
  if (!marketPrice) {return { reason: "MARKET_PRICE_UNAVAILABLE" }}
  if (typeof dependencies.isMarketPriceFresh !== "function" ||
      !dependencies.isMarketPriceFresh(marketPrice)) {
    return { reason: "STALE_MARKET_PRICE" }
  }
  try {
    const decision = strategyPolicy.evaluate({
      marketPrice,
      pairConfig: pairs[symbol],
      settings,
      portfolio: inventory.portfolio,
      recoveryLedger: inventory.recoveryLedger,
      marketMetadata: inventory.metadata,
      activeOrders: [],
      // This value only feeds the BUY intent, which shutdown filters out.
      lastBuyPrice: state.lastBuyPrices.get(symbol) ?? marketPrice.price,
    })
    return {
      plannedSell: decision.actions.find((action) => action.side === "SELL"),
      inventoryDisposition: decision.inventoryDisposition?.status ?? null,
    }
  } catch (error) {
    return { reason: "RECOVERY_SELL_PLAN_UNAVAILABLE",
      error }
  }
}

function createShutdownRecoverySellFailure({
  common,
  plannedSell,
  reason,
  inventoryDisposition,
}) {
  return {
    covered: false,
    ...common,
    reason,
    ...(plannedSell
      ? {
        requiredQuantity: plannedSell.quantity,
        requiredPrice: plannedSell.price,
      }
      : {}),
    ...(inventoryDisposition === undefined
      ? {}
      : { inventoryDisposition }),
  }
}

function getShutdownRecoverySellOrderFailure({ order } = {}) {
  const terminalOrUnknown = !["OPEN", "PARTIALLY_FILLED"].includes(order.status)
  const missingBrokerIdentity = typeof order.brokerOrderId !== "string" ||
    !order.brokerOrderId.trim()
  return terminalOrUnknown || missingBrokerIdentity
    ? "RECOVERY_SELL_STATE_UNRESOLVED"
    : null
}

function getShutdownRecoverySellComparisonReason({
  order,
  plannedSell,
  common,
}) {
  const quantityComparison = compareDecimal({
    left: order.remainingQuantity.amount,
    right: plannedSell.quantity,
  })
  if (quantityComparison !== 0) {
    return quantityComparison < 0
      ? "RECOVERY_SELL_UNDERSIZED"
      : "RECOVERY_SELL_OVERCOMMITTED"
  }
  const requiredPrice = common.outstandingRecoveryAmount === "0"
    ? "0"
    : plannedSell.price
  const minimumComparison = common.outstandingRecoveryAmount === "0" ? 1 : 0
  const priceComparison = compareDecimal({
    left: order.limitPrice?.amount ?? "0",
    right: requiredPrice,
  })
  return priceComparison < minimumComparison
    ? "RECOVERY_SELL_FINANCIALLY_INSUFFICIENT"
    : null
}

function compareShutdownRecoverySell({ inventory, plannedSell } = {}) {
  const { activeSells, common } = inventory
  if (!plannedSell) {
    return createShutdownRecoverySellFailure({
      common,
      reason: "RECOVERY_SELL_UNAVAILABLE",
      inventoryDisposition: inventory.inventoryDisposition ?? null,
    })
  }
  if (activeSells.length !== 1) {
    return createShutdownRecoverySellFailure({
      common,
      plannedSell,
      reason: activeSells.length === 0
        ? "RECOVERY_SELL_MISSING"
        : "MULTIPLE_ACTIVE_RECOVERY_SELLS",
    })
  }
  const [order] = activeSells
  const orderFailure = getShutdownRecoverySellOrderFailure({
    order,
  })
  if (orderFailure) {
    return createShutdownRecoverySellFailure({
      common,
      plannedSell,
      reason: orderFailure,
    })
  }
  const reason = getShutdownRecoverySellComparisonReason({
    order,
    plannedSell,
    common,
  })
  return {
    covered: reason === null,
    ...common,
    requiredQuantity: plannedSell.quantity,
    requiredPrice: plannedSell.price,
    committedPrice: order.limitPrice?.amount ?? null,
    reason,
  }
}

function assessShutdownRecoverySellCoverage({ dependencies, symbol } = {}) {
  const { pairs } = dependencies
  const inventory = getShutdownRecoveryInventory({ dependencies,
    symbol })
  if (inventory.errorReason) {
    return {
      covered: false,
      symbol,
      reason: inventory.errorReason,
      activeSellCount: inventory.activeSells.length,
    }
  }
  if (inventory.noRecoveryRequired) {
    const common = inventory.common ?? {
      activeQuantity: inventory.position?.quantity.amount ?? "0",
      keepQuantity: String(pairs[symbol]?.keepQuantity ?? "0"),
      sellableQuantity: "0",
      outstandingRecoveryAmount: "0",
      activeSellCount: 0,
      committedQuantity: "0",
    }
    return {
      covered: true,
      symbol,
      ...common,
      reason: common.outstandingRecoveryAmount !== "0"
        ? "KEEP_QUANTITY_RETAINED"
        : null,
    }
  }
  if (!inventory.metadata?.market) {
    return { covered: false,
      symbol,
      reason: "MARKET_METADATA_UNAVAILABLE" }
  }
  if (!inventory.requiresSell) {
    return inventory.activeSells.length === 0
      ? { covered: true,
        ...inventory.common }
      : { covered: false,
        ...inventory.common,
        reason: "RECOVERY_SELL_UNNECESSARY" }
  }
  const plan = getShutdownRecoverySellPlan({ dependencies,
    symbol,
    inventory })
  if (plan.reason) {
    return {
      covered: false,
      ...inventory.common,
      reason: plan.reason,
      error: plan.error,
    }
  }
  return compareShutdownRecoverySell({
    inventory: { ...inventory,
      inventoryDisposition: plan.inventoryDisposition },
    plannedSell: plan.plannedSell,
  })
}

function isShutdownRecoveryInputUnavailable({ assessment } = {}) {
  return ["MARKET_PRICE_UNAVAILABLE", "STALE_MARKET_PRICE", "MARKET_METADATA_UNAVAILABLE", "KEEP_QUANTITY_UNAVAILABLE", "RECOVERY_SELL_PLAN_UNAVAILABLE"].includes(assessment.reason)
}

async function cancelStaleShutdownRecoverySells({ dependencies, symbol, assessment } = {}) {
  const { state, getCurrentMarketMetadata, cancelAndReconcileRecoverySells } = dependencies
  const metadata = getCurrentMarketMetadata({ symbol })
  const activeSells = state.registry.getActiveOrders({ marketId: metadata.market.id })
    .filter((order) => order.side === "SELL")
  if (activeSells.length === 0) {
    return { ok: true,
      assessment,
      canceledStaleSell: false }
  }
  const cancellation = await cancelAndReconcileRecoverySells({
    symbol,
    marketId: metadata.market.id,
  })
  if (!cancellation?.ok || cancellation.data?.deferred === true) {
    return {
      ok: false,
      error: cancellation?.errors?.[0] ??
        shutdownRecoveryError({
          code: "SHUTDOWN_RECOVERY_CANCELLATION_UNRESOLVED",
          message: `Shutdown recovery SELL cancellation is unresolved for ${symbol}`,
        }),
    }
  }
  return {
    ok: true,
    assessment: assessShutdownRecoverySellCoverage({ dependencies,
      symbol }),
    canceledStaleSell: true,
  }
}

function hasPendingRecoveryManagedCancellation({ state, symbol }) {
  return [...(state.recoveryManagedCancellationClientOrderIds ?? [])].some((clientOrderId) =>
    state.registry.getOrder({ clientOrderId })?.market.symbol === symbol)
}

function isRecoverableManagedPause({ state, symbol }) {
  return state.recoveryManagedPausedMarkets?.has(symbol) === true &&
    state.durablePausedMarkets?.has(symbol) !== true &&
    state.operatorPausedMarkets?.has(symbol) !== true &&
    state.replacementIntents?.has(symbol) !== true &&
    state.trailingBuyRepriceIntents?.has(symbol) !== true &&
    state.safetyHaltRequired !== true &&
    state.accountingFailed !== true &&
    state.requiresReconciliation !== true &&
    !hasPendingRecoveryManagedCancellation({
      state,
      symbol,
    })
}

function getShutdownRecoveryReplacementBlocker({ dependencies, symbol } = {}) {
  const { state } = dependencies
  const strategyPauseBlocksReplacement = state.paused.has(symbol) &&
    !isRecoverableManagedPause({
      state,
      symbol,
    })
  const ownershipBlocksReplacement = dependencies.hasBlockingOpenOrdersForSymbol({
    symbol,
  })
  if (!strategyPauseBlocksReplacement && !ownershipBlocksReplacement) {
    return null
  }
  return shutdownRecoveryError({
    code: "SHUTDOWN_RECOVERY_REPLACEMENT_BLOCKED",
    message: `Shutdown recovery SELL replacement is blocked for ${symbol}`,
  })
}

function getShutdownRecoveryReplacementDeferredFailure({ replacement, symbol } = {}) {
  if (replacement.data?.deferred !== true) {return null}
  const reason = replacement.data.reason ?? "UNKNOWN"
  return shutdownRecoveryError({
    code: "SHUTDOWN_RECOVERY_REPLACEMENT_DEFERRED",
    message: `Shutdown recovery SELL replacement was deferred for ${symbol}: ${reason}`,
  })
}

function getShutdownRecoveryReplacementSkippedFailure({ replacement, symbol } = {}) {
  if (replacement.data?.skipped !== true) {return null}
  const reason = replacement.data.reason ?? "UNKNOWN"
  return shutdownRecoveryError({
    code: "SHUTDOWN_RECOVERY_REPLACEMENT_SKIPPED",
    message: `Shutdown recovery SELL replacement was skipped for ${symbol}: ${reason}`,
  })
}

function getShutdownRecoveryReplacementNotSubmittedFailure({ replacement, symbol } = {}) {
  const submittedSell = replacement.data?.submittedOrders?.some((order) => order.side === "SELL") === true
  if (submittedSell) {return null}
  const deferredReasons = replacement.data?.deferredActions
    ?.map((action) => action.reason)
    .filter(Boolean)
    .join(", ")
  const decision = replacement.data?.decision
  const decisionSummary = decision
    ? {
      action: decision.action,
      reason: decision.reason,
      actions: decision.actions?.map(({ side, quantity, price, reason: actionReason }) => ({
        side,
        quantity,
        price,
        reason: actionReason,
      })),
      inventoryDisposition: decision.inventoryDisposition,
    }
    : null
  const reason = decision?.reason || deferredReasons || "NO_SELL_SUBMITTED"
  return shutdownRecoveryError({
    code: "SHUTDOWN_RECOVERY_REPLACEMENT_NOT_SUBMITTED",
    message: `Shutdown recovery SELL replacement was not submitted for ${symbol}: ${reason}. Decision: ${JSON.stringify(decisionSummary)}. Deferred actions: ${JSON.stringify(replacement.data?.deferredActions ?? [])}`,
  })
}

function getShutdownRecoveryReplacementFailure({ replacement, symbol } = {}) {
  if (!replacement?.ok) {
    return replacement?.errors?.[0] ?? shutdownRecoveryError({
      code: "SHUTDOWN_RECOVERY_REPLACEMENT_FAILED",
      message: `Shutdown recovery SELL replacement failed for ${symbol}`,
    })
  }
  return getShutdownRecoveryReplacementDeferredFailure({
    replacement,
    symbol,
  }) ?? getShutdownRecoveryReplacementSkippedFailure({
    replacement,
    symbol,
  }) ?? getShutdownRecoveryReplacementNotSubmittedFailure({
    replacement,
    symbol,
  })
}

async function submitShutdownRecoveryReplacement({ dependencies, symbol } = {}) {
  const blocker = getShutdownRecoveryReplacementBlocker({
    dependencies,
    symbol,
  })
  if (blocker) {
    return {
      ok: false,
      error: blocker,
    }
  }
  const replacement = await dependencies.evaluateLatestTransition({
    symbol,
    shutdownRecoveryOnly: true,
  })
  const error = getShutdownRecoveryReplacementFailure({
    replacement,
    symbol,
  })
  if (error) {
    return {
      ok: false,
      error,
    }
  }
  return { ok: true }
}

async function reconcileRecoverySellForShutdownSymbol({ dependencies, symbol } = {}) {
  let assessment = assessShutdownRecoverySellCoverage({ dependencies,
    symbol })
  if (assessment.covered) {return { ok: true,
    assessment }}
  if (isShutdownRecoveryInputUnavailable({ assessment })) {
    return {
      ok: false,
      error: shutdownRecoveryError({
        code: "SHUTDOWN_RECOVERY_INPUT_UNAVAILABLE",
        message: `Shutdown recovery SELL cannot be safely evaluated for ${symbol}: ${assessment.reason}`,
      }),
    }
  }
  const cancellation = await cancelStaleShutdownRecoverySells({ dependencies,
    symbol,
    assessment })
  if (!cancellation.ok) {return cancellation}
  ({ assessment } = cancellation)
  if (assessment.covered) {
    return {
      ok: true,
      assessment,
      canceledStaleSell: cancellation.canceledStaleSell,
    }
  }
  const replacement = await submitShutdownRecoveryReplacement({ dependencies,
    symbol })
  if (!replacement.ok) {return replacement}
  assessment = assessShutdownRecoverySellCoverage({ dependencies,
    symbol })
  if (!assessment.covered) {
    return {
      ok: false,
      error: shutdownRecoveryError({
        code: "SHUTDOWN_RECOVERY_COVERAGE_INCOMPLETE",
        message: `Shutdown recovery SELL coverage remains incomplete for ${symbol}: ${assessment.reason}`,
      }),
    }
  }
  return {
    ok: true,
    assessment,
    replacedStaleSell: true,
  }
}

async function reconcileRecoverySellsForShutdown({ dependencies, symbols: requestedSymbols } = {}) {
  const { runTransition, isStopping, pairs, state } = dependencies
  const symbols = Array.isArray(requestedSymbols)
    ? requestedSymbols
    : Object.entries(pairs).filter(([, pairConfig]) => pairConfig.enabled === true).map(([symbol]) => symbol)
  return runTransition({
    task: async () => {
      if (isStopping?.() !== true) {
        return toResult({ error: shutdownRecoveryError({
          code: "SHUTDOWN_RECOVERY_REQUIRES_STOPPING_STATE",
          message: "Shutdown recovery SELL reconciliation requires the stopping state",
        }) })
      }
      const reconciledSymbols = []
      const failures = []
      for (const symbol of symbols) {
        const result = await reconcileRecoverySellForShutdownSymbol({ dependencies,
          symbol })
        if (!result.ok) {
          failures.push(result.error)
          continue
        }
        state.shutdownRecoveryReplanSymbols.delete(symbol)
        if (result.canceledStaleSell || result.replacedStaleSell) {
          reconciledSymbols.push(symbol)
        }
      }
      if (failures.length > 0) {
        return failureResult({
          errors: failures,
          category: "ORDER_TRANSITION",
          stage: "SHUTDOWN_RECOVERY_SELL_RECONCILIATION",
          retryable: true,
        })
      }
      return toResult({ data: { reconciledSymbols } })
    },
  })
}

async function auditShutdownRecoverySellCoverage({ dependencies, symbols: requestedSymbols } = {}) {
  const { runTransition, pairs } = dependencies
  const symbols = Array.isArray(requestedSymbols)
    ? requestedSymbols
    : Object.entries(pairs).filter(([, pairConfig]) => pairConfig.enabled === true).map(([symbol]) => symbol)
  return runTransition({
    task: async () => {
      const findings = []
      for (const symbol of symbols) {
        const assessment = assessShutdownRecoverySellCoverage({ dependencies,
          symbol })
        if (!assessment.covered) {
          findings.push(Object.freeze({
            symbol,
            reason: assessment.reason ?? "RECOVERY_SELL_COVERAGE_INVALID",
            requiredQuantity: assessment.requiredQuantity ?? null,
            committedQuantity: assessment.committedQuantity ?? null,
            requiredPrice: assessment.requiredPrice ?? null,
            committedPrice: assessment.committedPrice ?? null,
            outstandingRecoveryAmount: assessment.outstandingRecoveryAmount ?? null,
            activeSellCount: assessment.activeSellCount ?? 0,
          }))
        }
      }
      return toResult({
        data: Object.freeze({
          covered: findings.length === 0,
          findings: Object.freeze(findings),
          symbols: Object.freeze([...symbols]),
        }),
      })
    },
  })
}


const TERMINAL_ORDER_STATUSES = new Set(["FILLED", "CANCELED", "EXPIRED", "REJECTED"])
const SHUTDOWN_SELL_CANCELLATION_MAX_ATTEMPTS = 3


function getUnresolvedOwnedSellOrders(options = {}) {
  const { state, symbol, strategyId, positionId, cycleId } = options
  return state.registry.orders.filter((order) => {
    if (order.side !== "SELL" ||
        order.market?.symbol !== symbol ||
        TERMINAL_ORDER_STATUSES.has(order.status)) {
      return false
    }
    const ownership = state.registry.getOwnership({
      clientOrderId: order.clientOrderId,
      brokerOrderId: order.brokerOrderId,
    })
    if (strategyId !== undefined &&
        (typeof ownership?.strategyId !== "string" ||
          normalizeStrategyId({ strategyId: ownership.strategyId }) !==
            normalizeStrategyId({ strategyId }))) {
      return false
    }
    if (Object.hasOwn(options, "positionId") &&
        ownership?.positionId !== positionId) {
      return false
    }
    if (Object.hasOwn(options, "cycleId") &&
        ownership?.cycleId !== cycleId) {
      return false
    }
    return true
  })
}

function snapshotOwnedSellOrder({ state, order, symbol } = {}) {
  const ownership = state.registry.getOwnership({
    clientOrderId: order.clientOrderId,
    brokerOrderId: order.brokerOrderId,
  })
  return Object.freeze({
    clientOrderId: order.clientOrderId,
    brokerOrderId: order.brokerOrderId ?? null,
    status: order.status,
    side: order.side,
    market: order.market?.symbol ?? symbol,
    strategyId: ownership?.strategyId ?? null,
    positionId: ownership?.positionId ?? null,
    cycleId: ownership?.cycleId ?? null,
  })
}

function createOwnedSellShutdownFailure({ symbol, unresolvedOrders, attempts } = {}) {
  const report = unresolvedOrders.map((order) => ({
    clientOrderId: order.clientOrderId,
    brokerOrderId: order.brokerOrderId ?? null,
    status: order.status,
    side: order.side,
    market: order.market?.symbol ?? symbol,
    strategyId: order.strategyId ?? null,
    reason: order.strategyId
      ? "OWNED_ORDER_NOT_TERMINAL"
      : "ORDER_OWNERSHIP_UNPROVEN",
  }))
  const error = shutdownRecoveryError({
    code: "SHUTDOWN_OWNED_SELL_CANCELLATION_UNRESOLVED",
    message: `Harvester-owned SELL terminality could not be authoritatively proven after ${attempts.length} bounded cancellation/reconciliation attempt(s) for ${symbol}: ${JSON.stringify(report)}`,
  })
  error.unresolvedOrders = Object.freeze(report.map((order) => Object.freeze(order)))
  error.cancellationAttempts = Object.freeze([...attempts])
  return error
}

function getOwnedSellCancellationScopes({ state, symbol } = {}) {
  const scopes = new Map()
  for (const order of getUnresolvedOwnedSellOrders({ state, symbol })) {
    const ownership = state.registry.getOwnership({
      clientOrderId: order.clientOrderId,
      brokerOrderId: order.brokerOrderId,
    })
    if (typeof ownership?.strategyId !== "string") {
      continue
    }
    const scope = {
      strategyId: ownership.strategyId,
      positionId: ownership.positionId,
      cycleId: ownership.cycleId,
    }
    const key = JSON.stringify([
      scope.strategyId,
      scope.positionId ?? null,
      scope.cycleId ?? null,
    ])
    if (!scopes.has(key)) {
      scopes.set(key, scope)
    }
  }
  return [...scopes.values()]
}

async function cancelOwnedRecoverySellsForShutdownSymbol({ dependencies, symbol } = {}) {
  const {
    state,
    getCurrentMarketMetadata,
    cancelAndReconcileRecoverySells,
    reconcileOwnedOrders,
    runTransition,
  } = dependencies
  const attempts = []
  let metadata
  try {
    metadata = getCurrentMarketMetadata({ symbol })
  } catch (error) {
    metadata = undefined
    attempts.push({ operation: "getCurrentMarketMetadata", error: error?.message ?? String(error) })
  }
  let unresolvedOrders = getUnresolvedOwnedSellOrders({ state, symbol })
  let lastObservedOrders = unresolvedOrders.map((order) =>
    snapshotOwnedSellOrder({ state, order, symbol }))
  if (unresolvedOrders.length === 0) {
    return { ok: true, data: { symbol, processedOrders: 0, attempts } }
  }
  if (!metadata?.market?.id) {
    return {
      ok: false,
      error: createOwnedSellShutdownFailure({
        symbol,
        unresolvedOrders: lastObservedOrders,
        attempts,
      }),
    }
  }
  if (typeof cancelAndReconcileRecoverySells !== "function" ||
      typeof reconcileOwnedOrders !== "function" ||
      typeof runTransition !== "function") {
    return {
      ok: false,
      error: createOwnedSellShutdownFailure({
        symbol,
        unresolvedOrders: lastObservedOrders,
        attempts: [{
          operation: "cancellationPortsUnavailable",
          reason: "OWNED_SELL_CANCELLATION_UNAVAILABLE",
        }],
      }),
    }
  }

  const failures = []
  const unownedOrders = unresolvedOrders.filter((order) => {
    const ownership = state.registry.getOwnership({
      clientOrderId: order.clientOrderId,
      brokerOrderId: order.brokerOrderId,
    })
    return typeof ownership?.strategyId !== "string"
  })
  if (unownedOrders.length > 0) {
    failures.push(createOwnedSellShutdownFailure({
      symbol,
      unresolvedOrders: unownedOrders.map((order) =>
        snapshotOwnedSellOrder({ state, order, symbol })),
      attempts: [{
        operation: "ownershipResolution",
        reason: "ORDER_OWNERSHIP_UNPROVEN",
      }],
    }))
  }

  const scopes = getOwnedSellCancellationScopes({ state, symbol })
  let processedOrders = 0
  for (const scope of scopes) {
    let terminalityProven = false
    let lastScopeOrders = getUnresolvedOwnedSellOrders({
      state,
      symbol,
      strategyId: scope.strategyId,
      positionId: scope.positionId,
      cycleId: scope.cycleId,
    }).map((order) => snapshotOwnedSellOrder({ state, order, symbol }))
    for (let attempt = 1; attempt <= SHUTDOWN_SELL_CANCELLATION_MAX_ATTEMPTS; attempt += 1) {
      unresolvedOrders = getUnresolvedOwnedSellOrders({
        state,
        symbol,
        strategyId: scope.strategyId,
        positionId: scope.positionId,
        cycleId: scope.cycleId,
      })
      if (unresolvedOrders.length === 0) {
        let reconciliation
        try {
          reconciliation = await reconcileOwnedOrders({
            symbol,
            strategyId: scope.strategyId,
            recoveryMode: true,
          })
        } catch (error) {
          reconciliation = { ok: false, errors: [error] }
        }
        attempts.push({
          attempt,
          strategyId: scope.strategyId,
          operation: "authoritativeReconciliation",
          ok: reconciliation?.ok === true,
          error: reconciliation?.errors?.[0]?.message ?? null,
        })
        terminalityProven = reconciliation?.ok === true &&
          getUnresolvedOwnedSellOrders({
            state,
            symbol,
            strategyId: scope.strategyId,
            positionId: scope.positionId,
            cycleId: scope.cycleId,
          }).length === 0
        if (terminalityProven) {
          break
        }
        continue
      }
      const activeOrders = unresolvedOrders.filter((order) =>
        ["OPEN", "NEW", "PARTIALLY_FILLED", "PARTIAL"].includes(order.status))
      let cancellation
      if (activeOrders.length > 0) {
        try {
          cancellation = await runTransition({
            task: () => cancelAndReconcileRecoverySells({
              symbol,
              marketId: metadata.market.id,
              strategyId: scope.strategyId,
              positionId: scope.positionId,
              cycleId: scope.cycleId,
            }),
          })
        } catch (error) {
          cancellation = { ok: false, errors: [error] }
        }
        attempts.push({
          attempt,
          strategyId: scope.strategyId,
          positionId: scope.positionId ?? null,
          cycleId: scope.cycleId ?? null,
          operation: "cancelAndReconcileRecoverySells",
          ok: cancellation?.ok === true && cancellation.data?.deferred !== true,
          error: cancellation?.errors?.[0]?.message ?? null,
          unresolvedClientOrderIds: activeOrders.map((order) => order.clientOrderId),
        })
        processedOrders += cancellation?.ok === true && cancellation.data?.deferred !== true
          ? activeOrders.length
          : 0
        unresolvedOrders = getUnresolvedOwnedSellOrders({
          state,
          symbol,
          strategyId: scope.strategyId,
          positionId: scope.positionId,
          cycleId: scope.cycleId,
        })
        if (cancellation?.ok === true &&
            cancellation.data?.deferred !== true &&
            unresolvedOrders.length === 0) {
          terminalityProven = true
          break
        }
      } else {
        attempts.push({
          attempt,
          strategyId: scope.strategyId,
          positionId: scope.positionId ?? null,
          cycleId: scope.cycleId ?? null,
          operation: "authoritativeReconciliation",
          ok: false,
          reason: "NO_AUTHORITATIVE_ACTIVE_SELL_STATE",
          unresolvedClientOrderIds: unresolvedOrders.map((order) => order.clientOrderId),
        })
      }

      let reconciliation
      try {
        reconciliation = await reconcileOwnedOrders({
          symbol,
          strategyId: scope.strategyId,
          recoveryMode: true,
        })
      } catch (error) {
        reconciliation = { ok: false, errors: [error] }
      }
      attempts[attempts.length - 1].reconciliationOk = reconciliation?.ok === true
      attempts[attempts.length - 1].reconciliationError =
        reconciliation?.errors?.[0]?.message ?? null
      unresolvedOrders = getUnresolvedOwnedSellOrders({
        state,
        symbol,
        strategyId: scope.strategyId,
        positionId: scope.positionId,
        cycleId: scope.cycleId,
      })
      if (reconciliation?.ok === true && unresolvedOrders.length === 0) {
        terminalityProven = true
        break
      }
      if (unresolvedOrders.length > 0) {
        lastScopeOrders = unresolvedOrders.map((order) =>
          snapshotOwnedSellOrder({ state, order, symbol }))
      }
    }
    unresolvedOrders = getUnresolvedOwnedSellOrders({
      state,
      symbol,
      strategyId: scope.strategyId,
      positionId: scope.positionId,
      cycleId: scope.cycleId,
    })
    if (!terminalityProven) {
      const reportOrders = unresolvedOrders.length > 0
        ? unresolvedOrders.map((order) => snapshotOwnedSellOrder({ state, order, symbol }))
        : lastScopeOrders
      failures.push(createOwnedSellShutdownFailure({
        symbol,
        unresolvedOrders: reportOrders,
        attempts,
      }))
    }
  }

  const remaining = getUnresolvedOwnedSellOrders({ state, symbol })
  if (remaining.length > 0 && failures.length === 0) {
    failures.push(createOwnedSellShutdownFailure({
      symbol,
      unresolvedOrders: remaining.map((order) =>
        snapshotOwnedSellOrder({ state, order, symbol })),
      attempts,
    }))
  }
  if (failures.length > 0) {
    return { ok: false, error: failures[0] }
  }
  return { ok: true, data: { symbol, processedOrders, attempts } }
}

async function cancelOwnedSellsForShutdown({ dependencies, symbols: requestedSymbols } = {}) {
  const { pairs, isStopping } = dependencies
  if (isStopping?.() !== true) {
    return toResult({ error: shutdownRecoveryError({
      code: "SHUTDOWN_OWNED_SELL_CANCELLATION_REQUIRES_STOPPING_STATE",
      message: "Owned SELL cancellation requires the stopping state",
    }) })
  }
  const symbols = Array.isArray(requestedSymbols)
    ? requestedSymbols
    : Object.entries(pairs).filter(([, config]) => config.enabled === true).map(([symbol]) => symbol)
  const results = []
  const failures = []
  for (const symbol of symbols) {
    const result = await cancelOwnedRecoverySellsForShutdownSymbol({
      dependencies,
      symbol,
    })
    results.push(result)
    if (result?.ok !== true) {
      failures.push(result.error ?? result.errors?.[0] ?? new Error(`Owned SELL cancellation failed for ${symbol}`))
    }
  }
  if (failures.length > 0) {
    return failureResult({
      errors: failures,
      category: "ORDER_TRANSITION",
      stage: "SHUTDOWN_OWNED_SELL_CANCELLATION",
      retryable: true,
    })
  }
  return toResult({
    data: {
      canceledMarkets: results.filter((result) => result.data?.processedOrders > 0).map((result) => result.data.symbol),
      results,
    },
  })
}

async function auditOwnedSellTerminality({ dependencies, symbols: requestedSymbols } = {}) {
  const { pairs, state, runTransition } = dependencies
  const symbols = Array.isArray(requestedSymbols)
    ? requestedSymbols
    : Object.entries(pairs).filter(([, config]) => config.enabled === true).map(([symbol]) => symbol)
  return runTransition({
    task: async () => {
      const findings = []
      for (const symbol of symbols) {
        for (const order of getUnresolvedOwnedSellOrders({ state, symbol })) {
          const ownership = state.registry.getOwnership({
            clientOrderId: order.clientOrderId,
            brokerOrderId: order.brokerOrderId,
          })
          findings.push(Object.freeze({
            symbol,
            strategyId: ownership?.strategyId ?? null,
            clientOrderId: order.clientOrderId,
            brokerOrderId: order.brokerOrderId ?? null,
            side: order.side,
            status: order.status,
            reason: typeof ownership?.strategyId === "string"
              ? "OWNED_SELL_ORDER_NOT_TERMINAL"
              : "ORDER_OWNERSHIP_UNPROVEN",
          }))
        }
      }
      return toResult({
        data: Object.freeze({
          terminal: findings.length === 0,
          covered: findings.length === 0,
          findings: Object.freeze(findings),
          symbols: Object.freeze([...symbols]),
        }),
      })
    },
  })
}

export function createShutdownRecoveryWorkflow(dependencies = {}) {
  return Object.freeze({
    reconcileRecoverySellsForShutdown: (options = {}) => reconcileRecoverySellsForShutdown({ ...options,
      dependencies }),
    auditShutdownRecoverySellCoverage: (options = {}) => auditShutdownRecoverySellCoverage({ ...options,
      dependencies }),
    cancelOwnedSellsForShutdown: (options = {}) => cancelOwnedSellsForShutdown({ ...options,
      dependencies }),
    auditOwnedSellTerminality: (options = {}) => auditOwnedSellTerminality({ ...options,
      dependencies }),
  })
}
