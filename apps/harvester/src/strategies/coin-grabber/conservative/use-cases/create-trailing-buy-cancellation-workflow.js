import { CanonicalOrder } from "@coinzilla/entities"
import { addDecimal, compareDecimal, toResult } from "@coinzilla/utils"
import { HARVESTER_EVENT_NAMES } from "../../../../application/events/event-names.js"
import { mapOrderCancellationRequestedData } from "../../../../application/events/lifecycle-event-dtos.js"

function publishTrailingBuyCancellationOutcome({ context, canceledOrder }) {
  if (canceledOrder.status === "CANCELED") {
    context.publishOrderCancelled({
      order: canceledOrder,
    })
    return
  }
  context.publishOrderCancelFailed({
    order: canceledOrder,
    outcome: "NOT_CANCELED",
    error: new Error("Trailing BUY completed instead of being canceled"),
  })
}

async function applyTrailingBuyCancellationToRegistry({ context, symbol, order, canceledOrder }) {
  const update = context.state.registry.applyUpdate({
    order: canceledOrder,
  })
  if (update.unknown) {
    const error = new Error("Canceled trailing BUY is not registered by Harvester")
    context.publishOrderCancelFailed({
      order,
      outcome: "NOT_REGISTERED",
      error,
    })
    await context.pause({
      symbol,
      reason: "TRAILING_BUY_CANCELLATION_NOT_REGISTERED",
    })
    return toResult({
      error,
    })
  }
  context.state.registry = update.registry
  publishTrailingBuyCancellationOutcome({
    context,
    canceledOrder,
  })
  return toResult({
    data: {
      canceledOrder,
    },
  })
}

async function cancelTrailingBuyOrder({ context, symbol, order }) {
  const eligibility = await context.ensureCancellationEligible({
    symbol,
    order,
    reason: "TRAILING_BUY_CANCELLATION_INELIGIBLE",
  })
  if (!eligibility.ok) {
    return eligibility
  }
  const intent = await context.publishDurableIntent({
    eventName: HARVESTER_EVENT_NAMES.ORDER_CANCELLATION_REQUESTED,
    dataResult: mapOrderCancellationRequestedData({
      order,
      reason: "TRAILING_BUY_REPRICE",
    }),
  })
  if (!intent.ok) {
    const error = intent.errors?.[0] ?? new Error("Trailing BUY cancellation intent was not durably journaled")
    await context.pause({
      symbol,
      reason: "TRAILING_BUY_CANCEL_INTENT_NOT_DURABLE",
      error,
    })
    return toResult({
      errors: intent.errors ?? [error],
    })
  }
  let result
  try {
    result = await context.cancelOrderWithOperationalState({
      order,
      reason: "TRAILING_BUY_REPRICE",
    })
  } catch (error) {
    return context.markCancellationUnknown({
      symbol,
      order,
      reason: "TRAILING_BUY_CANCELLATION_UNCONFIRMED",
      error,
    })
  }
  if (!result?.ok || !(result.data instanceof CanonicalOrder)) {
    const errors = result?.errors ?? [new Error("Broker did not confirm a canonical BUY cancellation")]
    return context.markCancellationFailure({
      symbol,
      order,
      reason: "TRAILING_BUY_CANCELLATION_UNCONFIRMED",
      error: errors[0],
      cancellationResultOk: result?.ok,
      cancellationOutcome: result?.cancellationOutcome,
    })
  }
  return applyTrailingBuyCancellationToRegistry({
    context,
    symbol,
    order,
    canceledOrder: result.data,
  })
}


function matchesTrailingBuyFillIdentity({
      fill,
      order,
      matchesOwnedBuyExecutionIdentity,
    }) {
  return matchesOwnedBuyExecutionIdentity({
    fill,
    order,
  })
}

async function applyTrailingBuyFillHistory({ context, symbol, order, fills, matchesOwnedBuyExecutionIdentity }) {
  let reconciledQuantity = "0"
  const seenFillIds = new Set()
  for (const fill of fills) {
    if (!matchesTrailingBuyFillIdentity({
      fill,
      order,
      matchesOwnedBuyExecutionIdentity,
    })) {
      await context.pause({
        symbol,
        reason: "TRAILING_BUY_FILL_IDENTITY_MISMATCH",
      })
      return toResult({
        error: new Error("Recovered BUY fill does not match the canceled order"),
      })
    }
    const accounting = await context.updateTradingAccounting({
      fill,
    })
    if (!accounting?.ok) {
      const errors = accounting?.errors ?? [new Error("Recovered BUY fill accounting failed")]
      await context.pause({
        symbol,
        reason: "TRAILING_BUY_FILL_ACCOUNTING_FAILED",
        error: errors[0],
      })
      return toResult({ errors })
    }
    if (!seenFillIds.has(fill.id)) {
      reconciledQuantity = addDecimal({
        left: reconciledQuantity,
        right: fill.quantity.amount,
      })
      seenFillIds.add(fill.id)
    }
  }
  return toResult({ data: { reconciledQuantity } })
}

async function reconcileTrailingBuyFills({ context, symbol, order, canceledOrder, matchesOwnedBuyExecutionIdentity }) {
  const fillsResult = await context.broker.getFills({
    symbol,
    orderId: order.brokerOrderId,
  })
  if (!fillsResult?.ok || !Array.isArray(fillsResult.data)) {
    const errors = fillsResult?.errors ?? [new Error("Unable to reconcile trailing BUY fills after cancellation")]
    await context.pause({
      symbol,
      reason: "TRAILING_BUY_FILL_RECONCILIATION_FAILED",
      error: errors[0],
    })
    return toResult({ errors })
  }
  const reconciliation = await applyTrailingBuyFillHistory({
    context,
    symbol,
    order,
    fills: fillsResult.data,
    matchesOwnedBuyExecutionIdentity,
  })
  if (!reconciliation.ok) {
    return reconciliation
  }
  const { reconciledQuantity } = reconciliation.data
  if (compareDecimal({
    left: reconciledQuantity,
    right: canceledOrder.executedQuantity.amount,
  }) !== 0) {
    await context.pause({
      symbol,
      reason: "TRAILING_BUY_EXECUTED_QUANTITY_MISMATCH",
    })
    return toResult({
      error: new Error("Canceled BUY cumulative execution does not match reconciled fills"),
    })
  }
  return reconciliation
}


async function cancelAndReconcileTrailingBuyTransition({ context, symbol, order, matchesOwnedBuyExecutionIdentity }) {
  const cancellation = await cancelTrailingBuyOrder({
    context,
    symbol,
    order,
  })
  if (!cancellation.ok) {
    return cancellation
  }
  const { canceledOrder } = cancellation.data
  const fills = await reconcileTrailingBuyFills({
    context,
    symbol,
    order,
    canceledOrder,
    matchesOwnedBuyExecutionIdentity,
  })
  if (!fills.ok) {
    return fills
  }
  if (canceledOrder.status !== "CANCELED" || compareDecimal({
    left: fills.data.reconciledQuantity,
    right: "0",
  }) !== 0) {
    await context.pause({
      symbol,
      reason: "TRAILING_BUY_FILLED_DURING_CANCEL",
    })
    return toResult({
      error: new Error("Trailing BUY filled during cancellation; pair paused after fill reconciliation"),
    })
  }
  return toResult({
    data: {
      canceledOrder,
    },
  })
}



export function createTrailingBuyCancellationWorkflow({ matchesOwnedBuyExecutionIdentity } = {}) {
  if (typeof matchesOwnedBuyExecutionIdentity !== "function") {
    throw new TypeError("Trailing BUY cancellation workflow requires an owned-fill identity policy")
  }
  return (input = {}) => cancelAndReconcileTrailingBuyTransition({
    ...input,
    matchesOwnedBuyExecutionIdentity,
  })
}
