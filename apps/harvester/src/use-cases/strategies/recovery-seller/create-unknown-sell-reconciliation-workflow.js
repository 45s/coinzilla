import { toResult } from "@coinzilla/utils"
import { StrategyId } from "../../../domain/strategies/strategy-ids.js"
import {
  RECOVERY_SELLER_TRANSITION_ERROR_CODES,
  RecoverySellerTransitionError,
} from "../../../domain/strategies/recovery-seller/recovery-seller-transition-error.js"
import { failureResult, withFailure } from "../../recovery-failure.js"

/**
 * Recovery Seller order ownership and unknown-order reconciliation.
 * This module owns the Position-scoped single-active-SELL invariant and the
 * canonical resolution gate required before a previously UNKNOWN SELL can be
 * treated as active or terminal.
 */

/**
 * Determine whether a broker order status is terminal for Recovery Seller lifecycle handling.
 *
 * @param {string} status - Canonical broker order status.
 * @returns {boolean} True only for terminal order states.
 */
export function isTerminalRecoverySellerOrderStatus(status) {
  return ["FILLED", "CANCELED", "EXPIRED", "REJECTED"].includes(status)
}

/**
 * Fail closed when a terminal or UNKNOWN Recovery Seller SELL has not crossed its reconciliation boundary.
 *
 * @param {object} options
 * @param {object} options.state - Current order-registry and reconciliation state.
 * @param {Function} options.pause - Market safety-pause operation.
 * @param {object} options.order - Owned Recovery Seller order.
 * @param {string} options.symbol - Affected market symbol.
 * @returns {Promise<object|null>} A failure result when reconciliation is incomplete; otherwise null.
 */
export async function handleUnreconciledRecoverySellerSell({ state, pause, order, symbol } = {}) {
  const terminalSell = order.side === "SELL" && isTerminalRecoverySellerOrderStatus(order.status)
  if (!terminalSell || state.reconciledTerminalOrderClientIds.has(order.clientOrderId)) {
    return null
  }
  const error = new RecoverySellerTransitionError({
    message: "Recovery Seller terminal SELL has no committed mixed-SELL reconciliation",
    code: RECOVERY_SELLER_TRANSITION_ERROR_CODES.TERMINAL_SELL_RECONCILIATION_MISSING,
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
 * Record a Recovery Seller BUY that must be reconciled later without changing its SELL coverage.
 *
 * @param {object} options
 * @param {object} options.state - Current strategy runtime state.
 * @param {object} options.order - Partially filled BUY order.
 * @param {string} options.symbol - Affected market symbol.
 * @returns {object} A successful deferred-reconciliation result.
 */
export function deferRecoverySellerBuyReconciliation({ state, order, symbol } = {}) {
  state.deferredEvaluations.add(symbol)
  return toResult({
    data: {
      order,
      recoverySellerOrder: true,
      recoverySellReplanPending: true,
      recoveryReplacementDeferred: true,
      recoveryMode: true,
    },
  })
}

async function failRecoverySellerUnknownSellReconciliation({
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

function resolveRecoverySellerUnknownSellOrder({ state, activeSell, reconciliation } = {}) {
  if (reconciliation.data?.deferred === true) {
    return { deferred: true }
  }
  const resolvedOrder = reconciliation.data?.reconciledOrders?.find((candidate) =>
    candidate.clientOrderId === activeSell.clientOrderId)
  if (resolvedOrder && ["OPEN", "PARTIALLY_FILLED"].includes(resolvedOrder.status)) {
    return { activeSell: resolvedOrder }
  }
  if (resolvedOrder && isTerminalRecoverySellerOrderStatus(resolvedOrder.status) &&
      state.reconciledTerminalOrderClientIds?.has(resolvedOrder.clientOrderId) === true) {
    return { activeSell: null }
  }
  return {
    error: new RecoverySellerTransitionError({
      message: "UNKNOWN Recovery Seller SELL did not resolve to an authoritative active or reconciled terminal order",
      code: RECOVERY_SELLER_TRANSITION_ERROR_CODES.SELL_UNKNOWN_RECONCILIATION_INCOMPLETE,
      symbol: activeSell.market?.symbol,
      stage: "RS_SELL_UNKNOWN_RECONCILIATION",
    }),
  }
}

async function requestRecoverySellerUnknownSellReconciliation({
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
      error: new RecoverySellerTransitionError({
        message: "UNKNOWN Recovery Seller SELL requires identity-scoped canonical reconciliation",
        code: RECOVERY_SELLER_TRANSITION_ERROR_CODES.SELL_UNKNOWN_RECONCILIATION_UNAVAILABLE,
        symbol,
        stage: "RS_SELL_UNKNOWN_RECONCILIATION",
      }),
    }
  }
  const reconciliation = await dependencies.cancelAndReconcileRecoverySells({
    symbol,
    marketId: order.market.id,
    strategyId: StrategyId.RECOVERY_SELLER,
    positionId: ownership.positionId,
    cycleId: ownership.cycleId,
    reconcileOnly: true,
  })
  if (!reconciliation || reconciliation.ok !== true) {
    const failure = reconciliation ?? failureResult({
      error: new RecoverySellerTransitionError({
        message: "UNKNOWN Recovery Seller SELL canonical reconciliation returned no result",
        code: RECOVERY_SELLER_TRANSITION_ERROR_CODES.SELL_UNKNOWN_RECONCILIATION_FAILED,
        symbol,
        stage: "RS_SELL_UNKNOWN_RECONCILIATION",
      }),
      category: "ORDER_TRANSITION",
      stage: "RS_SELL_UNKNOWN_RECONCILIATION",
      retryable: true,
    })
    return {
      result: withFailure(failure, {
        category: "ORDER_TRANSITION",
        stage: "RS_SELL_UNKNOWN_RECONCILIATION",
        retryable: true,
      }),
    }
  }
  return resolveRecoverySellerUnknownSellOrder({
    state: dependencies.state,
    activeSell,
    reconciliation,
  })
}

async function reconcileUnknownActiveRecoverySellerSell({
  dependencies,
  order,
  activeSell,
  symbol,
} = {}) {
  const resolution = await requestRecoverySellerUnknownSellReconciliation({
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
      result: deferRecoverySellerBuyReconciliation({
        state: dependencies.state,
        order,
        symbol,
      }),
    }
  }
  if (resolution.error) {
    return failRecoverySellerUnknownSellReconciliation({
      dependencies,
      symbol,
      error: resolution.error,
    })
  }
  return { activeSell: resolution.activeSell }
}

/**
 * Validate Position-scoped Recovery Seller SELL ownership and the single-active-SELL invariant.
 *
 * @param {object} options
 * @param {object} options.dependencies - Runtime state, reconciliation and pause ports.
 * @param {object} options.order - Owned BUY or SELL order identifying the Position.
 * @param {string} options.symbol - Affected market symbol.
 * @returns {Promise<{activeSells?: object[], result?: object}>} Active SELL coverage or a fail-closed result.
 */
export async function validateSingleActiveRecoverySellerSell({
  dependencies,
  order,
  symbol,
} = {}) {
  const activeSells = getActiveRecoverySellerSells({
    state: dependencies.state,
    order,
  })
  if (activeSells.length > 1) {
    const error = new RecoverySellerTransitionError({
      message: "Recovery Seller Position has more than one active recovery SELL",
      code: RECOVERY_SELLER_TRANSITION_ERROR_CODES.MULTIPLE_ACTIVE_SELLS,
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
    const reconciliation = await reconcileUnknownActiveRecoverySellerSell({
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

function getActiveRecoverySellerSells({ state, order } = {}) {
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
    return ownership?.strategyId === StrategyId.RECOVERY_SELLER &&
      ownership.cycleId === buyOwnership?.cycleId &&
      ownership.positionId === buyOwnership?.positionId
  })
}

