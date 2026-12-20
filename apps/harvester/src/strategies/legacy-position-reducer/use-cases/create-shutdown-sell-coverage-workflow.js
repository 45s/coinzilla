import { compareDecimal, subtractDecimal, toResult } from "@coinzilla/utils"
import { StrategyId } from "../../../shared/domain/strategy-ids.js"

const TERMINAL_ORDER_STATUSES = new Set([
  "FILLED",
  "CANCELED",
  "EXPIRED",
  "REJECTED",
])

function getActiveLegacyPositionReducerSells({ state, symbol, marketId } = {}) {
  const orders = typeof state.registry.getActiveOrders === "function"
    ? state.registry.getActiveOrders({ marketId })
    : state.registry.orders
  return orders.filter((order) => {
    if (order.side !== "SELL" ||
        order.market?.symbol !== symbol ||
        TERMINAL_ORDER_STATUSES.has(order.status)) {
      return false
    }
    const ownership = state.registry.getOwnership({
      clientOrderId: order.clientOrderId,
      brokerOrderId: order.brokerOrderId,
    })
    return ownership?.strategyId === StrategyId.LEGACY_POSITION_REDUCER &&
      ownership.purpose === "RECOVERY_SELL"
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

function hasValidSellPlanIdentity({ order, ownership, sellDecision } = {}) {
  const orderIntent = sellDecision?.orderIntent
  return sellDecision?.decision?.outcome === "SUBMIT" &&
    Boolean(orderIntent) &&
    Boolean(order.brokerOrderId) &&
    ["OPEN", "PARTIALLY_FILLED"].includes(order.status) &&
    Boolean(ownership?.positionId) &&
    Boolean(ownership?.cycleId) &&
    typeof orderIntent.quantity === "string" &&
    typeof orderIntent.price === "string" &&
    typeof orderIntent.type === "string"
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

function matchesSellOwnership({ orderIntent, ownership } = {}) {
  return typeof orderIntent.positionId === "string" &&
    orderIntent.positionId === ownership.positionId &&
    typeof orderIntent.cycleId === "string" &&
    orderIntent.cycleId === ownership.cycleId
}

function isSellPlanCovered({ order, ownership, sellDecision } = {}) {
  if (!hasValidSellPlanIdentity({ order, ownership, sellDecision })) {
    return false
  }
  const orderIntent = sellDecision.orderIntent
  return hasExactSellQuantity({ order, orderIntent }) &&
    meetsRequiredSellPrice({ order, orderIntent }) &&
    order.type === orderIntent.type &&
    matchesSellOwnership({ orderIntent, ownership })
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

function getRefreshedLprCoverageInventory({ dependencies, state, symbol, marketId } = {}) {
  const portfolio = dependencies.getPortfolio()
  if (!portfolio || typeof portfolio.getPosition !== "function") {
    return createInventoryFailure({
      symbol,
      code: "LEGACY_POSITION_REDUCER_SHUTDOWN_PORTFOLIO_UNAVAILABLE",
      message: "LPR shutdown cannot verify SELL coverage without the refreshed strategy portfolio",
    })
  }
  const position = portfolio.getPosition({
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    marketId,
    symbol,
  })
  const activeSells = getActiveLegacyPositionReducerSells({
    state,
    symbol,
    marketId,
  })
  const quantity = position?.quantity?.amount ?? "0"
  if (compareDecimal({ left: quantity, right: "0" }) <= 0) {
    return activeSells.length === 0
      ? { noRecoveryRequired: true }
      : createInventoryFailure({
        symbol,
        code: "LEGACY_POSITION_REDUCER_SHUTDOWN_SELL_WITHOUT_POSITION",
        message: "An active LPR SELL has no remaining LPR Position to cover",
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
  const ownership = state.registry.getOwnership({
    clientOrderId: order.clientOrderId,
    brokerOrderId: order.brokerOrderId,
  })
  if (ownership?.strategyId !== StrategyId.LEGACY_POSITION_REDUCER ||
      !ownership.positionId ||
      !ownership.cycleId) {
    return createInventoryFailure({
      symbol,
      code: "LEGACY_POSITION_REDUCER_SHUTDOWN_SELL_OWNERSHIP_UNVERIFIED",
      message: "The active LPR Recovery SELL has no complete strategy/position/cycle ownership identity",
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

async function refreshLprShutdownAccount({ dependencies, symbol } = {}) {
  if (typeof dependencies.getPortfolio !== "function" ||
      typeof dependencies.refreshAccountSnapshot !== "function" ||
      typeof dependencies.getLegacyPositionReducerSellPlan !== "function") {
    return createCoverageFailure({
      symbol,
      code: "LEGACY_POSITION_REDUCER_SHUTDOWN_SELL_PLAN_UNAVAILABLE",
      message: "LPR shutdown requires a portfolio, canonical account refresh and the Recovery SELL planner",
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

async function auditRefreshedLprSellPlan({ dependencies, state, symbol, inventory } = {}) {
  const planResult = await dependencies.getLegacyPositionReducerSellPlan({
    state,
    symbol,
  })
  if (planResult?.ok !== true) {
    return createCoverageFailure({
      symbol,
      code: "LEGACY_POSITION_REDUCER_SHUTDOWN_SELL_PLAN_UNVERIFIED",
      message: "LPR shutdown could not produce a canonical Recovery SELL plan",
      cause: planResult?.errors?.[0],
    })
  }
  const sellDecision = planResult.data?.sellDecision
  if (!isSellPlanCovered({
    order: inventory.order,
    ownership: inventory.ownership,
    sellDecision,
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

async function auditLegacyPositionReducerSellCoverageForSymbol({
  dependencies,
  state,
  symbol,
} = {}) {
  const metadata = dependencies.getLegacyPositionReducerMarketMetadata?.({ symbol }) ??
    dependencies.getCurrentMarketMetadata?.({ symbol })
  if (!metadata?.market?.id) {
    return createCoverageFailure({
      symbol,
      code: "LEGACY_POSITION_REDUCER_SHUTDOWN_MARKET_UNAVAILABLE",
      message: "LPR shutdown cannot verify SELL coverage without canonical market metadata",
    })
  }
  const refreshFailure = await refreshLprShutdownAccount({ dependencies, symbol })
  if (refreshFailure) {
    return refreshFailure
  }
  const inventory = getRefreshedLprCoverageInventory({
    dependencies,
    state,
    symbol,
    marketId: metadata.market.id,
  })
  if (inventory.error) {
    return inventory.error
  }
  if (inventory.noRecoveryRequired) {
    return createNoRecoveryRequiredResult({ symbol })
  }
  return auditRefreshedLprSellPlan({
    dependencies,
    state,
    symbol,
    inventory,
  })
}

export function createLegacyPositionReducerShutdownSellCoverageWorkflow({
  dependencies = {},
} = {}) {
  return Object.freeze({
    audit: async ({ state, symbols = [], runTransition } = {}) => {
      const results = new Map()
      for (const symbol of symbols) {
        const task = () => auditLegacyPositionReducerSellCoverageForSymbol({
          dependencies,
          state,
          symbol,
        })
        const result = typeof runTransition === "function"
          ? await runTransition({ task })
          : await task()
        results.set(symbol, result)
      }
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
      return errors.length > 0
        ? {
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
        : toResult({
          data: {
            covered: true,
            symbols: symbols.map((symbol) => ({
              symbol,
              ...(results.get(symbol)?.data ?? {}),
              covered: true,
            })),
          },
        })
    },
  })
}
