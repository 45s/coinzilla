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
  return orders.filter((order) =>
    order.side === "SELL" &&
    order.market?.symbol === symbol &&
    !TERMINAL_ORDER_STATUSES.has(order.status) &&
    state.registry.getOwnership({
      clientOrderId: order.clientOrderId,
      brokerOrderId: order.brokerOrderId,
    })?.strategyId === StrategyId.LEGACY_POSITION_REDUCER)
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

function isSellPlanCovered({ order, ownership, sellDecision } = {}) {
  const orderIntent = sellDecision?.orderIntent
  if (sellDecision?.decision?.outcome !== "SUBMIT" ||
      !orderIntent ||
      !order.brokerOrderId ||
      !["OPEN", "PARTIALLY_FILLED"].includes(order.status) ||
      !ownership?.positionId ||
      !ownership?.cycleId ||
      typeof orderIntent.quantity !== "string" ||
      typeof orderIntent.price !== "string" ||
      typeof orderIntent.type !== "string") {
    return false
  }
  const remainingQuantity = getRemainingSellQuantity({ order })
  const sellPrice = order.limitPrice?.amount ?? order.price?.amount
  if (remainingQuantity === undefined || typeof sellPrice !== "string") {
    return false
  }
  return compareDecimal({
    left: remainingQuantity,
    right: orderIntent.quantity,
  }) === 0 &&
    compareDecimal({
      left: sellPrice,
      right: orderIntent.price,
    }) >= 0 &&
    order.type === orderIntent.type &&
    (!orderIntent.positionId || orderIntent.positionId === ownership.positionId) &&
    (!orderIntent.cycleId || orderIntent.cycleId === ownership.cycleId)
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
  if (typeof dependencies.getPortfolio !== "function" ||
      typeof dependencies.refreshAccountSnapshot !== "function" ||
      typeof dependencies.getLegacyPositionReducerSellPlan !== "function") {
    return createCoverageFailure({
      symbol,
      code: "LEGACY_POSITION_REDUCER_SHUTDOWN_SELL_PLAN_UNAVAILABLE",
      message: "LPR shutdown requires a portfolio, canonical account refresh and the Recovery SELL planner",
    })
  }
  const refreshResult = await dependencies.refreshAccountSnapshot({
    reason: "SHUTDOWN_RECOVERY_SELL_COVERAGE",
  })
  if (refreshResult?.ok !== true) {
    return createCoverageFailure({
      symbol,
      code: "LEGACY_POSITION_REDUCER_SHUTDOWN_ACCOUNT_REFRESH_FAILED",
      message: "LPR shutdown could not refresh canonical account state before SELL coverage proof",
      cause: refreshResult.errors?.[0],
    })
  }
  const portfolio = dependencies.getPortfolio()
  if (!portfolio || typeof portfolio.getPosition !== "function") {
    return createCoverageFailure({
      symbol,
      code: "LEGACY_POSITION_REDUCER_SHUTDOWN_PORTFOLIO_UNAVAILABLE",
      message: "LPR shutdown cannot verify SELL coverage without the refreshed strategy portfolio",
    })
  }
  const position = portfolio.getPosition({
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    marketId: metadata.market.id,
    symbol,
  })
  const activeSells = getActiveLegacyPositionReducerSells({
    state,
    symbol,
    marketId: metadata.market.id,
  })
  const quantity = position?.quantity?.amount ?? "0"
  if (compareDecimal({ left: quantity, right: "0" }) <= 0) {
    if (activeSells.length === 0) {
      return toResult({
        data: {
          symbol,
          covered: true,
          noRecoveryRequired: true,
          activeSellCount: 0,
        },
      })
    }
    return createCoverageFailure({
      symbol,
      code: "LEGACY_POSITION_REDUCER_SHUTDOWN_SELL_WITHOUT_POSITION",
      message: "An active LPR SELL has no remaining LPR Position to cover",
    })
  }
  if (activeSells.length !== 1) {
    return createCoverageFailure({
      symbol,
      code: "LEGACY_POSITION_REDUCER_SHUTDOWN_SELL_COVERAGE_UNVERIFIED",
      message: `LPR Position requires exactly one active Recovery SELL; found ${activeSells.length}`,
    })
  }
  const order = activeSells[0]
  const ownership = state.registry.getOwnership({
    clientOrderId: order.clientOrderId,
    brokerOrderId: order.brokerOrderId,
  })
  if (ownership?.strategyId !== StrategyId.LEGACY_POSITION_REDUCER ||
      !ownership.positionId ||
      !ownership.cycleId) {
    return createCoverageFailure({
      symbol,
      code: "LEGACY_POSITION_REDUCER_SHUTDOWN_SELL_OWNERSHIP_UNVERIFIED",
      message: "The active LPR Recovery SELL has no complete strategy/position/cycle ownership identity",
    })
  }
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
    order,
    ownership,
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
      clientOrderId: order.clientOrderId,
      brokerOrderId: order.brokerOrderId,
      positionId: ownership.positionId,
      cycleId: ownership.cycleId,
    },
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
