import { CanonicalOrder } from "@coinzilla/entities"
import { compareDecimal, toResult } from "@coinzilla/utils"
import { failureResult, withFailure } from "../../recovery-failure.js"
import { HARVESTER_EVENT_NAMES } from "../../../application/events/event-names.js"
import {
  mapOrderCancellationRequestedData,
  mapRecoveryCycleCompletedData,
} from "../../../application/events/lifecycle-event-dtos.js"
import { publishLifecycleEvent } from "../../../application/events/publish-lifecycle-event.js"

function recoverySellFailure({
  error,
  errors,
  category = "ORDER_TRANSITION",
  stage = "RECOVERY_SELL_CANCELLATION",
  retryable = true,
}) {
  return failureResult({
    ...(errors === undefined ? { error } : { errors }),
    category,
    stage,
    retryable,
  })
}

async function prepareRecoverySellCancellation({ context, order, symbol }) {
  const eligibility = await context.ensureCancellationEligible({
    symbol,
    order,
    reason: "RECOVERY_SELL_CANCELLATION_INELIGIBLE",
  })
  if (!eligibility.ok) {
    return withFailure(eligibility, {
      category: "ORDER_TRANSITION",
      stage: "RECOVERY_SELL_CANCELLATION",
      retryable: true,
    })
  }
  const intent = await context.publishDurableIntent({
    eventName: HARVESTER_EVENT_NAMES.ORDER_CANCELLATION_REQUESTED,
    dataResult: mapOrderCancellationRequestedData({
      order,
      reason: "BUY_FILLED_RECALCULATE_RECOVERY_SELL",
    }),
  })
  if (intent.ok) {
    return undefined
  }
  const error = intent.errors?.[0] ?? new Error("Recovery SELL cancellation intent was not durably journaled")
  await context.pause({
    symbol,
    reason: "RECOVERY_SELL_CANCEL_INTENT_NOT_DURABLE",
    error,
  })
  return recoverySellFailure({
    error,
    errors: intent.errors ?? [error],
    category: "DURABILITY",
    stage: "RECOVERY_SELL_CANCEL_INTENT",
  })
}

async function executeRecoverySellCancellation({ context, order, symbol }) {
  let result
  try {
    result = await context.cancelOrderWithOperationalState({
      order,
      reason: "BUY_FILLED_RECALCULATE_RECOVERY_SELL",
    })
  } catch (error) {
    const failed = await context.markCancellationUnknown({
      symbol,
      order,
      reason: "RECOVERY_SELL_CANCELLATION_UNCONFIRMED",
      error,
    })
    return withFailure(failed, {
      category: "ORDER_TRANSITION",
      stage: "RECOVERY_SELL_CANCELLATION",
      retryable: true,
    })
  }
  if (!result?.ok || !(result.data instanceof CanonicalOrder)) {
    const errors = result?.errors ?? [new Error("Broker did not confirm a canonical canceled order")]
    const failed = await context.markCancellationFailure({
      symbol,
      order,
      reason: "RECOVERY_SELL_CANCELLATION_UNCONFIRMED",
      error: errors[0],
      cancellationResultOk: result?.ok,
      cancellationOutcome: result?.cancellationOutcome,
    })
    return withFailure(failed, {
      category: "ORDER_TRANSITION",
      stage: "RECOVERY_SELL_CANCELLATION",
      retryable: true,
    })
  }
  return {
    ok: true,
    data: result.data,
  }
}

async function requestRecoverySellCancellation({ context, order, symbol }) {
  const preparation = await prepareRecoverySellCancellation({
    context,
    order,
    symbol,
  })
  if (preparation) {
    return preparation
  }
  return executeRecoverySellCancellation({
    context,
    order,
    symbol,
  })
}

function getRecoveryCycleCompletionFailure({ completion }) {
  if (!completion?.ok) {
    return {
      reason: completion?.data?.reason ?? "RECOVERY_CYCLE_COMPLETION_FAILED",
      errors: completion?.errors ?? [new Error("Recovery cycle completion evaluation failed")],
    }
  }
  const allowedContinuationReasons = [
    "RESIDUAL_INVENTORY_REQUIRES_SELL_THROUGH",
    "RECOVERY_PROFIT_TARGET_NOT_MET_CONTINUE_RECOVERY",
  ]
  if (completion.data?.eligible || allowedContinuationReasons.includes(completion.data?.reason)) {
    return undefined
  }
  return {
    reason: completion.data?.reason ?? "RECOVERY_CYCLE_COMPLETION_BLOCKED",
    error: new Error("Recovery cycle completion was not eligible after terminal FILLED reconciliation"),
  }
}

async function completeFilledRecoverySellCycle({ context, order, symbol }) {
  const completion = await context.completeRecoveryCycle({
    marketId: order.market.id,
    keepQuantity: String(context.pairs[symbol].keepQuantity),
    minProfit: String(context.pairs[symbol].minProfit),
    sellOrder: order,
  })
  if (completion?.ok && !completion.data?.eligible) {
    context.publishRecoveryCycleNotCompleted({
      order,
      completion,
    })
  }
  const failure = getRecoveryCycleCompletionFailure({ completion })
  if (failure) {
    await context.pause({
      symbol,
      reason: failure.reason,
      error: failure.errors?.[0] ?? failure.error,
    })
    return failure.errors
      ? toResult({ errors: failure.errors })
      : toResult({ error: failure.error })
  }
  return {
    ok: true,
    data: completion.data,
  }
}


function publishCompletedRecoverySellCycle({ context, order, symbol, completion }) {
  if (!completion.eligible) {
    return
  }
  publishLifecycleEvent({
    eventPublisher: context.eventPublisher,
    eventName: HARVESTER_EVENT_NAMES.RECOVERY_CYCLE_COMPLETED,
    dataResult: mapRecoveryCycleCompletedData({
      symbol,
      marketId: order.market.id,
      freeQuantity: completion.freeQuantity,
      keepQuantity: String(context.pairs[symbol].keepQuantity),
      minProfit: String(context.pairs[symbol].minProfit),
      realizedNetProfit: completion.realizedNetProfit,
      ...(completion.dust === undefined ? {} : { dust: completion.dust }),
    }),
  })
  context.state.completedRecoverySellSymbols.delete(symbol)
  context.state.completedRecoverySellOrdersBySymbol.delete(symbol)
  context.state.trailingBuy.set(symbol, true)
}

async function finishFilledRecoverySell({ context, order, symbol }) {
  if (compareDecimal({
    left: order.executedQuantity.amount,
    right: order.originalQuantity.amount,
  }) !== 0) {
    await context.pause({
      symbol,
      reason: "RECOVERY_SELL_FILLED_QUANTITY_MISMATCH",
    })
    return toResult({
      error: new Error("FILLED recovery SELL does not reconcile to its original quantity"),
    })
  }
  try {
    context.assertReconciledSellExecution({
      order,
    })
  } catch (error) {
    await context.pause({
      symbol,
      reason: "RECOVERY_SELL_FILL_RECONCILIATION_FAILED",
      error,
    })
    return toResult({
      error,
    })
  }
  const result = await completeFilledRecoverySellCycle({
    context,
    order,
    symbol,
  })
  if (!result.ok) {
    return result
  }
  publishCompletedRecoverySellCycle({
    context,
    order,
    symbol,
    completion: result.data,
  })
  context.state.replacementIntents.delete(symbol)
  context.state.sellExecutionTotals.delete(order.brokerOrderId)
  return toResult({
    data: {
      completed: result.data.eligible === true,
    },
  })
}

function publishRecoverySellCancellationOutcome({ context, canceledOrder }) {
  if (canceledOrder.status === "CANCELED") {
    context.publishOrderCancelled({
      order: canceledOrder,
    })
    return
  }
  context.publishOrderCancelFailed({
    order: canceledOrder,
    outcome: canceledOrder.status === "FILLED" ? "ALREADY_FILLED" : "TERMINAL_STATE_CHANGED",
    error: new Error(`Recovery SELL reached terminal status ${  canceledOrder.status  } while cancellation was in flight`),
  })
}

async function resolveRecoverySellCancellationOrder({ context, order, canceledOrder, symbol }) {
  const update = context.state.registry.applyUpdate({
    order: canceledOrder,
  })
  if (update.unknown) {
    const error = new Error("Canceled recovery SELL is not registered by Harvester")
    context.publishOrderCancelFailed({
      order,
      outcome: "NOT_REGISTERED",
      error,
    })
    await context.pause({
      symbol,
      reason: "CANCELED_ORDER_NOT_REGISTERED",
    })
    return recoverySellFailure({
      error,
      category: "OWNERSHIP_INTEGRITY",
      stage: "CANCELED_ORDER_REGISTRY_MATCH",
      retryable: false,
    })
  }

  const terminalStatuses = new Set(["CANCELED", "FILLED", "EXPIRED", "REJECTED"])
  let effectiveCanceledOrder = canceledOrder
  if (update.stale) {
    const latestOrder = context.state.registry.getOrder({
      clientOrderId: canceledOrder.clientOrderId,
    })
    if (!terminalStatuses.has(latestOrder?.status)) {
      const error = new Error("Recovery SELL cancellation response was stale relative to a newer non-terminal order update")
      context.publishOrderCancelFailed({
        order,
        outcome: "CANCELLATION_RESPONSE_STALE",
        error,
      })
      await context.pause({
        symbol,
        reason: "RECOVERY_SELL_CANCELLATION_RESPONSE_STALE",
        error,
      })
      return recoverySellFailure({
        error,
        category: "ORDER_TRANSITION",
        stage: "RECOVERY_SELL_CANCELLATION_RESPONSE_STALE",
        retryable: true,
      })
    }
    effectiveCanceledOrder = latestOrder
  }
  context.state.registry = update.registry
  return toResult({
    data: {
      canceledOrder: effectiveCanceledOrder,
    },
  })
}

async function rejectUnconfirmedRecoverySellCancellation({ context, order, symbol }) {
  const error = new Error("Recovery SELL did not reach an authoritative terminal state")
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
    error: new Error("Recovery SELL cancellation did not reach a terminal state"),
  })
}

async function rejectRecoverySellQuantityMismatch({ context, symbol }) {
  const error = new Error("Non-FILLED terminal recovery SELL reports its full original quantity as executed")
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

async function applyRecoverySellCancellation({ context, order, canceledOrder, symbol }) {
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
  })
  const terminalReconciliation = await context.reconcileTerminalOrderFills({
    order: effectiveCanceledOrder,
  })
  if (!terminalReconciliation?.ok) {
    return terminalReconciliation
  }
  context.state.reconciledTerminalOrderClientIds.add(effectiveCanceledOrder.clientOrderId)
  if (effectiveCanceledOrder.status === "FILLED") {
    context.state.completedOrderTransitions.add(effectiveCanceledOrder.clientOrderId)
    context.state.completedRecoverySellSymbols.add(symbol)
    context.state.completedRecoverySellOrdersBySymbol.set(symbol, effectiveCanceledOrder)
    return finishFilledRecoverySell({
      context,
      order: effectiveCanceledOrder,
      symbol,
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


async function processRecoverySellCancellation({ context, order, symbol }) {
  if (order.status === "PENDING") {
    context.state.replacementIntents.add(symbol)
    return toResult({
      data: {
        deferred: true,
        reason: "RECOVERY_SELL_PENDING_ACKNOWLEDGEMENT",
      },
    })
  }
  if (order.status === "UNKNOWN") {
    const error = new Error("Cannot safely cancel a recovery SELL with unknown status")
    context.publishOrderCancelFailed({
      order,
      outcome: "ORDER_STATE_UNKNOWN",
      error,
    })
    await context.pause({
      symbol,
      reason: "RECOVERY_SELL_ORDER_STATE_UNKNOWN",
    })
    return recoverySellFailure({
      error,
    })
  }
  const result = await requestRecoverySellCancellation({
    context,
    order,
    symbol,
  })
  if (!result?.ok) {
    return result
  }
  return applyRecoverySellCancellation({
    context,
    order,
    canceledOrder: result.data,
    symbol,
  })
}

async function cancelRecoverySells({ context, symbol, marketId, getOwnedActiveOrders }) {
  const activeSells = getOwnedActiveOrders({
    state: context.state,
    marketId,
  }).filter((order) => order.side === "SELL")
  for (const order of activeSells) {
    context.logger?.info?.({
      message: "Harvester recovery SELL cancellation requested",
      reason: "BUY_FILLED_RECALCULATE_RECOVERY_SELL",
      symbol,
      clientOrderId: order.clientOrderId,
      brokerOrderId: order.brokerOrderId,
    })
    const result = await processRecoverySellCancellation({
      context,
      order,
      symbol,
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



export function createRecoverySellCancellationWorkflow({ getOwnedActiveOrders } = {}) {
  if (typeof getOwnedActiveOrders !== "function") {
    throw new TypeError("Recovery SELL cancellation workflow requires an owned-order query")
  }
  return (input = {}) => cancelRecoverySells({
    ...input,
    getOwnedActiveOrders,
  })
}
