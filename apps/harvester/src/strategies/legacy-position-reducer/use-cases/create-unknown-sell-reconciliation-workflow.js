import { toResult } from "@coinzilla/utils"
import { StrategyId } from "../../../shared/domain/strategy-ids.js"
import {
  LEGACY_POSITION_REDUCER_TRANSITION_ERROR_CODES,
  LegacyPositionReducerTransitionError,
} from "../domain/transition-error.js"
import { failureResult, withFailure } from "../../../use-cases/recovery-failure.js"

/**
 * Legacy Position Reducer order ownership and unknown-order reconciliation.
 * This module owns the Position-scoped single-active-SELL invariant and the
 * canonical resolution gate required before a previously UNKNOWN SELL can be
 * treated as active or terminal.
 */

/**
 * Determine whether a broker order status is terminal for Legacy Position Reducer lifecycle handling.
 *
 * @param {string} status - Canonical broker order status.
 * @returns {boolean} True only for terminal order states.
 */
export function isTerminalLegacyPositionReducerOrderStatus(status) {
  return ["FILLED", "CANCELED", "EXPIRED", "REJECTED"].includes(status)
}

/**
 * Fail closed when a terminal or UNKNOWN Legacy Position Reducer SELL has not crossed its reconciliation boundary.
 *
 * @param {object} options
 * @param {object} options.state - Current order-registry and reconciliation state.
 * @param {Function} options.pause - Market safety-pause operation.
 * @param {object} options.order - Owned Legacy Position Reducer order.
 * @param {string} options.symbol - Affected market symbol.
 * @returns {Promise<object|null>} A failure result when reconciliation is incomplete; otherwise null.
 */
export async function handleUnreconciledLegacyPositionReducerSell({ state, pause, order, symbol } = {}) {
  const terminalSell = order.side === "SELL" && isTerminalLegacyPositionReducerOrderStatus(order.status)
  if (!terminalSell || state.reconciledTerminalOrderClientIds.has(order.clientOrderId)) {
    return null
  }
  const error = new LegacyPositionReducerTransitionError({
    message: "Legacy Position Reducer terminal SELL has no committed mixed-SELL reconciliation",
    code: LEGACY_POSITION_REDUCER_TRANSITION_ERROR_CODES.TERMINAL_SELL_RECONCILIATION_MISSING,
    symbol,
    stage: "RS_TERMINAL_SELL_RECONCILIATION",
  })
  await pause({
    symbol,
    reason: "RS_TERMINAL_SELL_RECONCILIATION_MISSING",
    error,
  })
  return failureResult({
    error,
    category: "ACCOUNTING_INTEGRITY",
    stage: "RS_TERMINAL_SELL_RECONCILIATION",
    retryable: false,
  })
}

/**
 * Record a Legacy Position Reducer BUY that must be reconciled later without changing its SELL coverage.
 *
 * @param {object} options
 * @param {object} options.state - Current strategy runtime state.
 * @param {object} options.order - Partially filled BUY order.
 * @param {string} options.symbol - Affected market symbol.
 * @returns {object} A successful deferred-reconciliation result.
 */
export function deferLegacyPositionReducerBuyReconciliation({ state, order, symbol } = {}) {
  state.deferredEvaluations.add(symbol)
  return toResult({
    data: {
      order,
      legacyPositionReducerOrder: true,
      recoverySellReplanPending: true,
      recoveryReplacementDeferred: true,
      recoveryMode: true,
    },
  })
}

async function failLegacyPositionReducerUnknownSellReconciliation({
  dependencies,
  symbol,
  error,
} = {}) {
  await dependencies.pause({
    symbol,
    reason: "RS_SELL_UNKNOWN_RECONCILIATION_FAILED",
    error,
  })
  return {
    result: failureResult({
      error,
      category: "ACCOUNTING_INTEGRITY",
      stage: "RS_SELL_UNKNOWN_RECONCILIATION",
      retryable: false,
    }),
  }
}

function resolveLegacyPositionReducerUnknownSellOrder({ state, activeSell, reconciliation } = {}) {
  if (reconciliation.data?.deferred === true) {
    return { deferred: true }
  }
  const resolvedOrder = reconciliation.data?.reconciledOrders?.find((candidate) =>
    candidate.clientOrderId === activeSell.clientOrderId)
  if (resolvedOrder && ["OPEN", "PARTIALLY_FILLED"].includes(resolvedOrder.status)) {
    return { activeSell: resolvedOrder }
  }
  if (resolvedOrder && isTerminalLegacyPositionReducerOrderStatus(resolvedOrder.status) &&
      state.reconciledTerminalOrderClientIds?.has(resolvedOrder.clientOrderId) === true) {
    return { activeSell: null }
  }
  return {
    error: new LegacyPositionReducerTransitionError({
      message: "UNKNOWN Legacy Position Reducer SELL did not resolve to an authoritative active or reconciled terminal order",
      code: LEGACY_POSITION_REDUCER_TRANSITION_ERROR_CODES.SELL_UNKNOWN_RECONCILIATION_INCOMPLETE,
      symbol: activeSell.market?.symbol,
      stage: "RS_SELL_UNKNOWN_RECONCILIATION",
    }),
  }
}

async function requestLegacyPositionReducerUnknownSellReconciliation({
  dependencies,
  order,
  activeSell,
  symbol,
} = {}) {
  const ownership = dependencies.state.registry.getOwnership({
    clientOrderId: activeSell.clientOrderId,
    brokerOrderId: activeSell.brokerOrderId,
  })
  if (typeof dependencies.cancelAndReconcileRecoverySells !== "function" ||
      !ownership?.positionId || !ownership?.cycleId) {
    return {
      error: new LegacyPositionReducerTransitionError({
        message: "UNKNOWN Legacy Position Reducer SELL requires identity-scoped canonical reconciliation",
        code: LEGACY_POSITION_REDUCER_TRANSITION_ERROR_CODES.SELL_UNKNOWN_RECONCILIATION_UNAVAILABLE,
        symbol,
        stage: "RS_SELL_UNKNOWN_RECONCILIATION",
      }),
    }
  }
  const reconciliation = await dependencies.cancelAndReconcileRecoverySells({
    symbol,
    marketId: order.market.id,
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    positionId: ownership.positionId,
    cycleId: ownership.cycleId,
    reconcileOnly: true,
  })
  if (!reconciliation || reconciliation.ok !== true) {
    const failure = reconciliation ?? failureResult({
      error: new LegacyPositionReducerTransitionError({
        message: "UNKNOWN Legacy Position Reducer SELL canonical reconciliation returned no result",
        code: LEGACY_POSITION_REDUCER_TRANSITION_ERROR_CODES.SELL_UNKNOWN_RECONCILIATION_FAILED,
        symbol,
        stage: "RS_SELL_UNKNOWN_RECONCILIATION",
      }),
      category: "ORDER_TRANSITION",
      stage: "RS_SELL_UNKNOWN_RECONCILIATION",
      retryable: true,
    })
    await dependencies.pause({
      symbol,
      reason: "RS_SELL_UNKNOWN_RECONCILIATION_FAILED",
      error: failure.errors?.[0] ?? new Error("UNKNOWN SELL reconciliation failed without an error detail."),
    })
    return {
      result: withFailure(failure, {
        category: "ORDER_TRANSITION",
        stage: "RS_SELL_UNKNOWN_RECONCILIATION",
        retryable: true,
      }),
    }
  }
  return resolveLegacyPositionReducerUnknownSellOrder({
    state: dependencies.state,
    activeSell,
    reconciliation,
  })
}

async function reconcileUnknownActiveLegacyPositionReducerSell({
  dependencies,
  order,
  activeSell,
  symbol,
} = {}) {
  const resolution = await requestLegacyPositionReducerUnknownSellReconciliation({
    dependencies,
    order,
    activeSell,
    symbol,
  })
  if (resolution.result) {
    return resolution
  }
  if (resolution.deferred) {
    return {
      result: deferLegacyPositionReducerBuyReconciliation({
        state: dependencies.state,
        order,
        symbol,
      }),
    }
  }
  if (resolution.error) {
    return failLegacyPositionReducerUnknownSellReconciliation({
      dependencies,
      symbol,
      error: resolution.error,
    })
  }
  return { activeSell: resolution.activeSell }
}

/**
 * Validate Position-scoped Legacy Position Reducer SELL ownership and the single-active-SELL invariant.
 *
 * @param {object} options
 * @param {object} options.dependencies - Runtime state, reconciliation and pause ports.
 * @param {object} options.order - Owned BUY or SELL order identifying the Position.
 * @param {string} options.symbol - Affected market symbol.
 * @returns {Promise<{activeSells?: object[], result?: object}>} Active SELL coverage or a fail-closed result.
 */
export async function validateSingleActiveLegacyPositionReducerSell({
  dependencies,
  order,
  symbol,
} = {}) {
  const activeSells = getActiveLegacyPositionReducerSells({
    state: dependencies.state,
    order,
  })
  if (activeSells.length > 1) {
    const error = new LegacyPositionReducerTransitionError({
      message: "Legacy Position Reducer Position has more than one active recovery SELL",
      code: LEGACY_POSITION_REDUCER_TRANSITION_ERROR_CODES.MULTIPLE_ACTIVE_SELLS,
      symbol,
      stage: "RS_SINGLE_ACTIVE_SELL_INVARIANT",
    })
    await dependencies.pause({
      symbol,
      reason: "RS_MULTIPLE_ACTIVE_SELL_ORDERS",
      error,
    })
    return {
      result: failureResult({
        error,
        category: "ACCOUNTING_INTEGRITY",
        stage: "RS_SINGLE_ACTIVE_SELL_INVARIANT",
        retryable: false,
      }),
    }
  }
  if (activeSells[0]?.status === "UNKNOWN") {
    const reconciliation = await reconcileUnknownActiveLegacyPositionReducerSell({
      dependencies,
      order,
      activeSell: activeSells[0],
      symbol,
    })
    if (reconciliation.result) {
      return reconciliation
    }
    return {
      activeSells: reconciliation.activeSell ? [reconciliation.activeSell] : [],
    }
  }
  return { activeSells }
}

function getActiveLegacyPositionReducerSells({ state, order } = {}) {
  const buyOwnership = state.registry.getOwnership({
    clientOrderId: order.clientOrderId,
    brokerOrderId: order.brokerOrderId,
  })
  return state.registry.getActiveOrders({
    marketId: order.market.id,
  }).filter((activeOrder) => {
    if (activeOrder.side !== "SELL") {
      return false
    }
    const ownership = state.registry.getOwnership({
      clientOrderId: activeOrder.clientOrderId,
      brokerOrderId: activeOrder.brokerOrderId,
    })
    return ownership?.strategyId === StrategyId.LEGACY_POSITION_REDUCER &&
      ownership.cycleId === buyOwnership?.cycleId &&
      ownership.positionId === buyOwnership?.positionId
  })
}

