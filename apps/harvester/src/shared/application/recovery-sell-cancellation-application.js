/**
 * Applies an acknowledged Recovery SELL cancellation and completes its terminal lifecycle.
 */
import {
  RECOVERY_SELL_CANCELLATION_ERROR_CODES,
  RecoverySellCancellationError,
} from "../domain/orders/recovery-sell-cancellation-error.js"
import { compareDecimal, toResult } from "@coinzilla/utils"
import { recoverySellFailure } from "./recovery-sell-canonical-order.js"
import { resolveRecoverySellCancellationOrder } from "./recovery-sell-stale-order-reconciliation.js"
import { publishRecoverySellCancellationOutcome } from "./recovery-sell-cancellation-command.js"

async function rejectUnconfirmedRecoverySellCancellation({ context,
  order,
  symbol }) {
  const error = new RecoverySellCancellationError({
    message: "Recovery SELL did not reach an authoritative terminal state",
    code: RECOVERY_SELL_CANCELLATION_ERROR_CODES.CANCELLATION_UNCONFIRMED,
    symbol,
    order,
    stage: "RECOVERY_SELL_CANCEL_CONFIRMATION",
    operation: "getCanonicalOrder",
  })
  context.publishOrderCancelFailed({
    order,
    outcome: "CANCELLATION_UNCONFIRMED",
    error,
  })
  await context.pause({
    symbol,
    reason: "RECOVERY_SELL_CANCELLATION_UNCONFIRMED",
    error,
  })
  return recoverySellFailure({
    error: new RecoverySellCancellationError({
      message: "Recovery SELL cancellation did not reach a terminal state",
      code: RECOVERY_SELL_CANCELLATION_ERROR_CODES.CANCELLATION_UNCONFIRMED,
      symbol,
      order,
      stage: "RECOVERY_SELL_CANCEL_CONFIRMATION",
      operation: "cancelAndReconcile",
    }),
  })
}

async function rejectRecoverySellQuantityMismatch({ context,
  symbol }) {
  const error = new RecoverySellCancellationError({
    message: "Non-FILLED terminal recovery SELL reports its full original quantity as executed",
    code: RECOVERY_SELL_CANCELLATION_ERROR_CODES.TERMINAL_QUANTITY_MISMATCH,
    symbol,
    stage: "RECOVERY_SELL_TERMINAL_QUANTITY",
    operation: "reconcileTerminalOrderFills",
  })
  await context.pause({
    symbol,
    reason: "RECOVERY_SELL_TERMINAL_STATUS_QUANTITY_MISMATCH",
  })
  return toResult({ error })
}

function hasFullRecoverySellExecution({ order }) {
  return compareDecimal({
    left: order.executedQuantity.amount,
    right: order.originalQuantity.amount,
  }) === 0
}

function ensureRecoverySellCancellationMarkers(state) {
  state.reconciledTerminalOrderClientIds ??= new Set()
  state.completedOrderTransitions ??= new Set()
}

async function completeFilledOwnedSellCancellation({
  context,
  order,
  symbol,
  strategyId,
  completeFilledRecoverySell,
} = {}) {
  ensureRecoverySellCancellationMarkers(context.state)
  context.state.completedOrderTransitions.add(order.clientOrderId)
  if (typeof completeFilledRecoverySell !== "function") {
    return toResult({
      data: {
        filled: true,
        canceled: false,
        terminalReconciled: true,
      },
    })
  }
  return completeFilledRecoverySell({
    context,
    order,
    symbol,
    strategyId,
  })
}

export async function applyRecoverySellCancellation({ context,
  order,
  canceledOrder,
  symbol,
  strategyId,
  completeFilledRecoverySell,
  markPendingRecoverySell }) {
  const resolution = await resolveRecoverySellCancellationOrder({
    context,
    order,
    canceledOrder,
    symbol,
  })
  if (!resolution?.ok) {
    return resolution
  }
  const effectiveCanceledOrder = resolution.data.canceledOrder
  const terminalStatuses = new Set(["CANCELED", "FILLED", "EXPIRED", "REJECTED"])
  if (!terminalStatuses.has(effectiveCanceledOrder.status)) {
    return rejectUnconfirmedRecoverySellCancellation({
      context,
      order: effectiveCanceledOrder,
      symbol,
    })
  }
  publishRecoverySellCancellationOutcome({
    context,
    canceledOrder: effectiveCanceledOrder,
    symbol,
  })
  const terminalReconciliation = await context.reconcileTerminalOrderFills({
    order: effectiveCanceledOrder,
  })
  if (!terminalReconciliation?.ok) {
    return terminalReconciliation
  }
  ensureRecoverySellCancellationMarkers(context.state)
  context.state.reconciledTerminalOrderClientIds.add(effectiveCanceledOrder.clientOrderId)
  if (effectiveCanceledOrder.status === "FILLED") {
    return completeFilledOwnedSellCancellation({
      context,
      order: effectiveCanceledOrder,
      symbol,
      strategyId,
      completeFilledRecoverySell,
      markPendingRecoverySell,
    })
  }
  if (hasFullRecoverySellExecution({ order: effectiveCanceledOrder })) {
    return rejectRecoverySellQuantityMismatch({
      context,
      symbol,
    })
  }
  return toResult({
    data: {
      canceled: true,
    },
  })
}
