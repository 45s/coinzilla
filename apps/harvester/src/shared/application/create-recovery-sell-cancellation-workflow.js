/**
 * Shared Recovery SELL cancellation and reconciliation coordinator.
 *
 * This module owns the ordered cancellation-intent, broker-cancel, canonical
 * state, terminal-fill, and reservation-release boundary for an owned Recovery
 * SELL. Strategy-specific UNKNOWN-order resolution and ownership-scope policies
 * are injected by the owning strategy through public composition.
 */

import {
  RECOVERY_SELL_CANCELLATION_ERROR_CODES,
  RecoverySellCancellationError,
} from "../domain/orders/recovery-sell-cancellation-error.js"
import { toResult } from "@coinzilla/utils"
import { normalizeStrategyId } from "../domain/strategy-ids.js"
import { requestRecoverySellCancellation } from "./recovery-sell-cancellation-command.js"
import { applyRecoverySellCancellation } from "./recovery-sell-cancellation-application.js"
import {
  canReconcileUnknownRecoverySell,
  reconcileUnknownRecoverySellOrder,
  rejectUnknownRecoverySellOrder,
} from "./recovery-sell-canonical-order.js"
import { resolveRecoverySellCancellationOrder } from "./recovery-sell-stale-order-reconciliation.js"

async function resolveRecoverySellOrderBeforeCancellation({
  context,
  order,
  symbol,
  strategyId,
  allowUnknownOrderReconciliation,
} = {}) {
  if (order.status !== "UNKNOWN") {
    return toResult({ data: { order } })
  }
  if (canReconcileUnknownRecoverySell({
    context,
    order,
    strategyId,
    allowUnknownOrderReconciliation,
  })) {
    return reconcileUnknownRecoverySellOrder({
      context,
      order,
      symbol,
    })
  }
  return rejectUnknownRecoverySellOrder({
    context,
    order,
    symbol,
    error: new RecoverySellCancellationError({
      message: "UNKNOWN Recovery SELL requires an injected strategy-owned canonical reconciliation capability",
      code: RECOVERY_SELL_CANCELLATION_ERROR_CODES.UNKNOWN_ORDER_LOOKUP_UNAVAILABLE,
      symbol,
      order,
      stage: "RECOVERY_SELL_UNKNOWN_RECONCILIATION",
      operation: "resolveRecoverySellOrderBeforeCancellation",
    }),
  })
}

async function cancelOpenRecoverySellOrder({ context,
  order,
  symbol,
  strategyId,
  completeFilledRecoverySell,
  markPendingRecoverySell }) {
  const result = await requestRecoverySellCancellation({
    context,
    order,
    symbol,
  })
  if (result?.ok !== true) {
    return result
  }
  return applyRecoverySellCancellation({
    context,
    order,
    canceledOrder: result.data,
    symbol,
    strategyId,
    completeFilledRecoverySell,
    markPendingRecoverySell,
  })
}

async function processResolvedRecoverySellCancellation({
  context,
  currentOrder,
  symbol,
  strategyId,
  completeFilledRecoverySell,
  markPendingRecoverySell,
}) {
  if (currentOrder.status === "PENDING") {
    if (typeof markPendingRecoverySell === "function") {
      await markPendingRecoverySell({ context,
        symbol,
        strategyId })
    }
    return toResult({
      data: {
        deferred: true,
        reason: "RECOVERY_SELL_PENDING_ACKNOWLEDGEMENT",
      },
    })
  }
  if (["CANCELED", "FILLED", "EXPIRED", "REJECTED"].includes(currentOrder.status)) {
    return applyRecoverySellCancellation({
      context,
      order: currentOrder,
      canceledOrder: currentOrder,
      symbol,
      strategyId,
      completeFilledRecoverySell,
      markPendingRecoverySell,
    })
  }
  if (!["OPEN", "PARTIALLY_FILLED"].includes(currentOrder.status)) {
    return rejectUnknownRecoverySellOrder({
      context,
      order: currentOrder,
      symbol,
      error: new RecoverySellCancellationError({
        message: "Recovery SELL has no authoritative cancellable broker state",
        code: RECOVERY_SELL_CANCELLATION_ERROR_CODES.CANONICAL_ORDER_UNAVAILABLE,
        symbol,
        order: currentOrder,
        stage: "RECOVERY_SELL_CANCEL_STATE",
        operation: "cancelOrder",
      }),
    })
  }
  return cancelOpenRecoverySellOrder({
    context,
    order: currentOrder,
    symbol,
    strategyId,
    completeFilledRecoverySell,
    markPendingRecoverySell,
  })
}

async function processRecoverySellCancellation({
  context,
  order,
  symbol,
  strategyId,
  allowUnknownOrderReconciliation,
  completeFilledRecoverySell,
  markPendingRecoverySell,
}) {
  const resolution = await resolveRecoverySellOrderBeforeCancellation({
    context,
    order,
    symbol,
    strategyId,
    allowUnknownOrderReconciliation,
  })
  if (resolution?.ok !== true) {
    return resolution
  }
  return processResolvedRecoverySellCancellation({
    context,
    currentOrder: resolution.data.order,
    symbol,
    strategyId,
    completeFilledRecoverySell,
    markPendingRecoverySell,
  })
}

function resolveReconciledActiveRecoverySellFills({ context,
  order,
  symbol,
  strategyId,
  reconciledOrder }) {
  if (!reconciledOrder) {
    return rejectUnknownRecoverySellOrder({
      context,
      order,
      symbol,
      error: new RecoverySellCancellationError({
        message: "Active Recovery SELL fill reconciliation returned no canonical order",
        code: RECOVERY_SELL_CANCELLATION_ERROR_CODES.ACTIVE_FILL_RECONCILIATION_ORDER_MISSING,
        symbol,
        order,
        stage: "RECOVERY_SELL_ACTIVE_FILL_RECONCILIATION",
        operation: "reconcileOwnedOrderFills",
      }),
    })
  }
  if (["FILLED", "CANCELED", "EXPIRED", "REJECTED"].includes(reconciledOrder.status)) {
    return applyRecoverySellCancellation({
      context,
      order: reconciledOrder,
      canceledOrder: reconciledOrder,
      symbol,
      strategyId,
    })
  }
  if (["OPEN", "PARTIALLY_FILLED"].includes(reconciledOrder.status)) {
    return toResult({
      data: {
        order: reconciledOrder,
        fillsReconciled: true,
      },
    })
  }
  return rejectUnknownRecoverySellOrder({
    context,
    order: reconciledOrder,
    symbol,
    error: new RecoverySellCancellationError({
      message: "Canonical Recovery SELL fill reconciliation did not resolve to an active or terminal order",
      code: RECOVERY_SELL_CANCELLATION_ERROR_CODES.ACTIVE_FILL_RECONCILIATION_STATE_UNRESOLVED,
      symbol,
      order: reconciledOrder,
      stage: "RECOVERY_SELL_ACTIVE_FILL_RECONCILIATION",
      operation: "reconcileOwnedOrderFills",
    }),
  })
}

async function reconcileActiveRecoverySellFills({ context,
  order,
  symbol,
  strategyId }) {
  if (typeof context.reconcileOwnedOrderFills !== "function") {
    return rejectUnknownRecoverySellOrder({
      context,
      order,
      symbol,
      error: new RecoverySellCancellationError({
        message: "Active Recovery SELL reconciliation requires canonical history and fill reconciliation",
        code: RECOVERY_SELL_CANCELLATION_ERROR_CODES.ACTIVE_FILL_RECONCILIATION_UNAVAILABLE,
        symbol,
        order,
        stage: "RECOVERY_SELL_ACTIVE_FILL_RECONCILIATION",
        operation: "reconcileOwnedOrderFills",
      }),
    })
  }
  const result = await context.reconcileOwnedOrderFills({
    order,
  })
  if (result?.ok !== true) {
    return result
  }
  return resolveReconciledActiveRecoverySellFills({
    context,
    order,
    symbol,
    strategyId,
    reconciledOrder: result.data?.order,
  })
}

function createUnknownRecoverySellStatusError({ currentOrder, symbol }) {
  return new RecoverySellCancellationError({
    message: "Canonical Recovery SELL did not resolve to an active or reconciled terminal state",
    code: RECOVERY_SELL_CANCELLATION_ERROR_CODES.UNKNOWN_ORDER_STATUS,
    symbol,
    order: currentOrder,
    stage: "RECOVERY_SELL_UNKNOWN_STATUS",
    operation: "resolveRecoverySellOrderBeforeCancellation",
  })
}

async function processRecoverySellReconciliation({ context,
  order,
  symbol,
  strategyId,
  allowUnknownOrderReconciliation }) {
  const resolution = await resolveRecoverySellOrderBeforeCancellation({
    context,
    order,
    symbol,
    strategyId,
    allowUnknownOrderReconciliation,
  })
  if (resolution?.ok !== true) {
    return resolution
  }
  const { order: currentOrder } = resolution.data
  if (currentOrder.status === "PENDING") {
    return toResult({
      data: {
        order: currentOrder,
        deferred: true,
      },
    })
  }
  if (["CANCELED", "FILLED", "EXPIRED", "REJECTED"].includes(currentOrder.status)) {
    const terminalResult = await applyRecoverySellCancellation({
      context,
      order: currentOrder,
      canceledOrder: currentOrder,
      symbol,
      strategyId,
    })
    if (terminalResult?.ok !== true) {
      return terminalResult
    }
    return toResult({
      data: {
        order: currentOrder,
        terminalReconciled: true,
      },
    })
  }
  if (!["OPEN", "PARTIALLY_FILLED"].includes(currentOrder.status)) {
    return rejectUnknownRecoverySellOrder({
      context,
      order: currentOrder,
      symbol,
      error: createUnknownRecoverySellStatusError({
        currentOrder,
        symbol,
      }),
    })
  }
  return reconcileActiveRecoverySellFills({
    context,
    order: currentOrder,
    symbol,
    strategyId,
  })
}

async function reconcileRecoverySellsWithoutCancellation({
  context,
  activeSells,
  symbol,
  strategyId,
  allowUnknownOrderReconciliation,
}) {
  const reconciledOrders = []
  for (const order of activeSells) {
    context.logger?.info?.({
      message: "Harvester Recovery SELL reconciliation requested",
      reason: "UNKNOWN_SELL_CANONICAL_RECONCILIATION",
      symbol,
      clientOrderId: order.clientOrderId,
      brokerOrderId: order.brokerOrderId,
    })
    const result = await processRecoverySellReconciliation({
      context,
      order,
      symbol,
      strategyId,
      allowUnknownOrderReconciliation,
    })
    if (result?.ok !== true) {
      return result
    }
    if (result.data?.deferred === true) {
      return toResult({
        data: {
          deferred: true,
          reconciledOrders,
        },
      })
    }
    reconciledOrders.push(result.data.order)
  }
  return toResult({
    data: {
      reconciledOrders,
    },
  })
}


function isRecoverySellCancellationTarget({
  context,
  order,
  strategyId,
  positionId,
  cycleId,
}) {
  if (order.side !== "SELL") {
    return false
  }
  if (strategyId === undefined) {
    return true
  }
  const ownership = context.state.registry.getOwnership({
    clientOrderId: order.clientOrderId,
    brokerOrderId: order.brokerOrderId,
  })
  const sameStrategy = typeof ownership?.strategyId === "string" &&
    normalizeStrategyId({ strategyId: ownership.strategyId }) ===
      normalizeStrategyId({ strategyId })
  return sameStrategy &&
    ownership.positionId === positionId &&
    ownership.cycleId === cycleId
}

async function cancelActiveRecoverySells({
  context,
  activeSells,
  symbol,
  strategyId,
  allowUnknownOrderReconciliation,
  completeFilledRecoverySell,
  markPendingRecoverySell,
} = {}) {
  for (const order of activeSells) {
    context.logger?.info?.({
      message: "Harvester Recovery SELL cancellation requested",
      reason: "BUY_FILLED_RECALCULATE_RECOVERY_SELL",
      symbol,
      clientOrderId: order.clientOrderId,
      brokerOrderId: order.brokerOrderId,
    })
    const result = await processRecoverySellCancellation({
      context,
      order,
      symbol,
      strategyId,
      allowUnknownOrderReconciliation,
      completeFilledRecoverySell,
      markPendingRecoverySell,
    })
    if (!result?.ok || result.data?.deferred === true) {
      return result
    }
  }
  return toResult({
    data: {
      canceled: activeSells.length,
    },
  })
}

async function cancelRecoverySells({
  context,
  symbol,
  marketId,
  strategyId,
  positionId,
  cycleId,
  getOwnedActiveOrders,
  reconcileOnly = false,
  allowUnknownOrderReconciliation,
  validateCancellationScope,
  completeFilledRecoverySell,
  markPendingRecoverySell,
}) {
  if (typeof validateCancellationScope === "function") {
    const scopeFailure = await validateCancellationScope({
      context,
      symbol,
      strategyId,
      positionId,
      cycleId,
    })
    if (scopeFailure !== undefined && scopeFailure !== null) {
      return scopeFailure
    }
  }
  const activeSells = getOwnedActiveOrders({
    state: context.state,
    marketId,
    strategyId,
  }).filter((order) => isRecoverySellCancellationTarget({
    context,
    order,
    strategyId,
    positionId,
    cycleId,
  }))
  if (reconcileOnly === true) {
    return reconcileRecoverySellsWithoutCancellation({
      context,
      activeSells,
      symbol,
      strategyId,
      allowUnknownOrderReconciliation,
    })
  }
  return cancelActiveRecoverySells({
    context,
    activeSells,
    symbol,
    strategyId,
    allowUnknownOrderReconciliation,
    completeFilledRecoverySell,
    markPendingRecoverySell,
  })
}


/**
 * Create the shared Recovery SELL cancellation and reconciliation operations.
 *
 * @param {object} options
 * @param {Function} [options.getOwnedActiveOrders] - Scoped owned-order query.
 * @param {Function} [options.allowUnknownOrderReconciliation] - Strategy-owned UNKNOWN-order resolver.
 * @param {Function} [options.validateCancellationScope] - Strategy-owned cancellation ownership policy.
 * @param {Function} [options.completeFilledRecoverySell] - Strategy-owned terminal FILLED lifecycle completion.
 * @param {Function} [options.markPendingRecoverySell] - Strategy-owned pending replacement-intent update.
 * @returns {object} Cancellation, canonical-state reconciliation, and terminal-cycle operations.
 */
export function createRecoverySellCancellationWorkflow({
  getOwnedActiveOrders,
  allowUnknownOrderReconciliation,
  validateCancellationScope,
  completeFilledRecoverySell,
  markPendingRecoverySell,
} = {}) {
  if (typeof getOwnedActiveOrders !== "function") {
    throw new TypeError("Recovery SELL cancellation workflow requires an owned-order query")
  }
  return (input = {}) => cancelRecoverySells({
    ...input,
    getOwnedActiveOrders,
    allowUnknownOrderReconciliation,
    validateCancellationScope,
    completeFilledRecoverySell,
    markPendingRecoverySell,
  })
}
