import { compareDecimal } from "@coinzilla/utils"
import { GridCalculationError } from "../domain/calculation-error.js"
import {
  createGridRuntimeError,
  GRID_RUNTIME_ERROR_CODES,
  GridRuntimeError,
} from "../domain/runtime-error.js"
import { StrategyId } from "../../../shared/domain/strategy-ids.js"
import { traceGridOrder } from "./trace-order.js"

import { accumulateFill } from "./fill-accumulation.js"
import {
  findOwnedFilledOrderOrClearState,
  findOwnedLevel,
  processResolvedFilledOrder,
} from "./fill-replacement-workflow.js"

function deferFilledOrder({ context,
orderKey }) {
  if (context.submissionUnresolved) {
    return {
      matched: true,
      deferred: true,
      unknown: true,
      reasonCode: "GRID_SUBMISSION_OUTCOME_UNKNOWN",
      reason: "Grid fill replacement is blocked until the previous broker submission has an exact reconciled outcome.",
    }
  }
  if (context.pendingFillReconciliation.has(orderKey)) {
    return {
      matched: true,
      deferred: true,
      reason: "fill-commission-reconciliation",
    }
  }
  if (!context.isTradingReady({
    symbol: context.settings.symbol,
    strategyId: StrategyId.GRID,
  })) {
    return {
      matched: true,
      deferred: true,
      reasonCode: "GRID_TRADING_NOT_READY",
      reason: "Grid fill replacement is deferred because account/user-data readiness is closed.",
    }
  }
  return undefined
}

/**
 * Prefer accumulated canonical fill evidence; leave missing required values for
 * the caller's fail-closed validation rather than inventing a quote notional.
 */
function traceFilledOrderDecision({
    context,
    orderKey,
    result,
  }) {
  traceGridOrder({
    context,
    stage: "fill.replacement.decision",
    details: {
      orderId: orderKey,
      outcome: resolveFillProcessingOutcome({ result,
        completedOutcome: "COMPLETED" }),
      reasonCode: result?.reasonCode,
      reason: result?.reason ? `REASON: ${result.reason}` : undefined,
    },
  })
}

function resolveFillProcessingOutcome({ result,
  completedOutcome }) {
  if (result?.unknown) {
    return "UNKNOWN"
  }
  if (result?.deferred) {
    return "DEFERRED"
  }
  return completedOutcome
}

async function processFilledOrder({
  context,
  orderKey,
  executedOrder,
  clientOrderId,
  placeOrder,
}) {
  const deferred = deferFilledOrder({
    context,
    orderKey,
  })
  if (deferred) {
    traceGridOrder({
      context,
      stage: "fill.replacement.decision",
      details: {
        orderId: orderKey,
        outcome: "DEFERRED",
        reasonCode: deferred.reasonCode ?? "GRID_FILL_REPLACEMENT_DEFERRED",
        reason: `REASON: ${deferred.reason ?? "Fill replacement predicates are not satisfied."}`,
      },
    })
    return deferred
  }
  const ownedOrderState = findOwnedFilledOrderOrClearState({
    context,
    orderKey,
    clientOrderId,
  })
  if (!ownedOrderState) {
    traceGridOrder({
      context,
      stage: "fill.replacement.decision",
      details: {
        orderId: orderKey,
        outcome: "SKIPPED",
        reasonCode: "GRID_FILLED_ORDER_NOT_OWNED",
        reason: "REASON: No active Grid level owns the filled order identity; replacement is not authorized.",
      },
    })
    return undefined
  }
  const result = await processResolvedFilledOrder({
    context,
    orderKey,
    executedOrder,
    clientOrderId,
    placeOrder,
    ownedOrderState,
  })
  traceFilledOrderDecision({ context,
    orderKey,
    result })
  return result
}

async function processPendingFilledOrders({ context,
placeOrder,
processFilledOrderOnce }) {
  const ready = context.isTradingReady({
    symbol: context.settings.symbol,
    strategyId: StrategyId.GRID,
  })
  traceGridOrder({
    context,
    stage: "fill.pending_processing.input",
    details: {
      ready,
      pendingFilledOrderCount: context.pendingFilledOrders.size,
      pendingFillReconciliationCount: context.pendingFillReconciliation.size,
      outcome: ready ? "PROCESSING" : "WAIT",
      reasonCode: ready ? "GRID_FILL_PROCESSING_READY" : "GRID_TRADING_NOT_READY",
      reason: ready
        ? "REASON: Grid readiness is open; pending canonical filled orders may be processed."
        : "REASON: Grid readiness is closed; pending canonical fills remain deferred.",
    },
  })
  if (!ready) {
    return
  }
  for (const [orderKey, executedOrder] of context.pendingFilledOrders) {
    const result = await processFilledOrderOnce({
      context,
      orderKey,
      executedOrder,
      clientOrderId: executedOrder.clientOrderId,
      placeOrder,
    })
    traceGridOrder({
      context,
      stage: "fill.pending_processing.output",
      details: {
        orderId: orderKey,
        status: executedOrder.status,
        outcome: resolveFillProcessingOutcome({ result,
          completedOutcome: "PROCESSED" }),
        reasonCode: result?.reasonCode,
        reason: result?.reason ? `REASON: ${result.reason}` : undefined,
      },
    })
  }
}

function markFillReconciliationState({ context,
orderKey,
executedOrder }) {
  const accumulated = context.accumulatedFills.get(orderKey)
  const reportedQuantity = executedOrder.executedQuantity?.amount ?? executedOrder.executedQuantity
  const observedQuantity = accumulated?.quantity ?? "0"
  const hasReportedQuantity = typeof reportedQuantity === "string" &&
    compareDecimal({
      left: reportedQuantity,
      right: "0",
    }) > 0
  const hasObservedQuantity = compareDecimal({
    left: observedQuantity,
    right: "0",
  }) > 0
  const missingQuantity = hasReportedQuantity &&
    compareDecimal({
      left: observedQuantity,
      right: reportedQuantity,
    }) < 0
  const missingQuantityEvidence = !hasReportedQuantity && !hasObservedQuantity
  if (context.pendingFillIdsByOrder.has(orderKey) || missingQuantity || missingQuantityEvidence) {
    context.pendingFillReconciliation.add(orderKey)
  } else if (accumulated !== undefined || typeof reportedQuantity === "string") {
    context.pendingFillReconciliation.delete(orderKey)
  }
}

function createFilledOrderProcessor() {
  const processingFilledOrders = new Set()
  return async function processFilledOrderOnce(input) {
    const { orderKey } = input
    if (processingFilledOrders.has(orderKey)) {
      return {
        matched: true,
        deferred: true,
        reason: "replacement-submission-in-flight",
      }
    }
    processingFilledOrders.add(orderKey)
    try {
      return await processFilledOrder(input)
    } finally {
      processingFilledOrders.delete(orderKey)
    }
  }
}

function getGridOrderEventIdentity(executedOrder) {
  return executedOrder?.orderId ?? executedOrder?.id ??
    executedOrder?.brokerOrderId ?? executedOrder?.clientOrderId
}

function getGridOrderTraceIdentityDetails(executedOrder) {
  return {
    orderId: getGridOrderEventIdentity(executedOrder),
    clientOrderId: executedOrder?.clientOrderId,
    brokerOrderId: executedOrder?.brokerOrderId,
    side: executedOrder?.side,
    status: executedOrder?.status,
  }
}

function getGridOrderTraceExecutionDetails(executedOrder) {
  return {
    price: executedOrder?.price?.amount ?? executedOrder?.price,
    executedQuantity: executedOrder?.executedQuantity?.amount ?? executedOrder?.executedQuantity,
    orderTimestamp: executedOrder?.updateTime ?? executedOrder?.time ?? executedOrder?.timestamp,
  }
}

function getGridOrderTraceOrderDetails(executedOrder) {
  return {
    ...getGridOrderTraceIdentityDetails(executedOrder),
    ...getGridOrderTraceExecutionDetails(executedOrder),
  }
}

function getGridOrderTraceFillDetails(fill) {
  return {
    fillId: fill?.id,
    fillQuantity: fill?.quantity?.amount ?? fill?.quantity,
    commission: fill?.commission?.amount ?? fill?.commission,
    commissionStatus: fill?.commissionStatus,
    fillTimestamp: fill?.timestamp,
  }
}

function traceGridOrderEventInput({ context,
  executedOrder,
  fill }) {
  traceGridOrder({
    context,
    stage: "order_event.input",
    details: {
      ...getGridOrderTraceOrderDetails(executedOrder),
      ...getGridOrderTraceFillDetails(fill),
      outcome: "RECEIVED",
    },
  })
}

function traceSkippedGridOrderEvent({ context,
  reasonCode,
  reason,
  orderId }) {
  traceGridOrder({
    context,
    stage: "order_event.output",
    details: {
      orderId,
      outcome: "SKIPPED",
      reasonCode,
      reason: `REASON: ${reason}`,
    },
  })
}

function resolveGridOrderEventOwnership({
    context,
    executedOrder,
  }) {
  if (context.stopped || !executedOrder ||
      executedOrder.symbol !== context.settings.symbol) {
    traceSkippedGridOrderEvent({
      context,
      reasonCode: context.stopped ? "GRID_RUNTIME_STOPPED" : "GRID_ORDER_EVENT_SYMBOL_MISMATCH",
      reason: "The Grid runtime is stopped or the order event does not belong to this configured market.",
    })
    return undefined
  }
  const orderId = getGridOrderEventIdentity(executedOrder)
  if (orderId === undefined || orderId === null) {
    traceSkippedGridOrderEvent({
      context,
      reasonCode: "GRID_ORDER_EVENT_IDENTITY_MISSING",
      reason: "Grid cannot correlate the order event to an owned order without a canonical order identity.",
    })
    return undefined
  }
  const orderKey = String(orderId)
  const ownedLevel = findOwnedLevel({
    context,
    orderKey,
    clientOrderId: executedOrder.clientOrderId,
  })
  if (!ownedLevel) {
    traceGridOrder({
      context,
      stage: "order_event.output",
      details: {
        orderId: orderKey,
        clientOrderId: executedOrder.clientOrderId,
        outcome: "IGNORED_UNOWNED",
        reasonCode: "GRID_ORDER_NOT_OWNED",
        reason: "REASON: No configured Grid level owns this order identity; no Grid fill accounting was applied.",
      },
    })
    return undefined
  }
  return {
    orderId,
    orderKey,
  }
}

function traceNonTerminalGridOrderEvent({ context,
  orderKey,
  executedOrder }) {
  traceGridOrder({
    context,
    stage: "order_event.output",
    details: {
      orderId: orderKey,
      status: executedOrder.status,
      outcome: "OBSERVED_NON_TERMINAL",
      reasonCode: "GRID_ORDER_NOT_FILLED",
      reason: "REASON: The owned order is not FILLED; replacement planning is not eligible yet.",
    },
  })
}

function resolveProcessedOrderEventOutcome(result) {
  if (result?.unknown) {
    return "UNKNOWN"
  }
  if (result?.deferred) {
    return "DEFERRED"
  }
  return result?.matched ? "PROCESSED" : "NO_MATCH"
}

function traceProcessedGridOrderEvent({ context,
  orderKey,
  executedOrder,
  result }) {
  traceGridOrder({
    context,
    stage: "order_event.output",
    details: {
      orderId: orderKey,
      status: executedOrder.status,
      outcome: resolveProcessedOrderEventOutcome(result),
      reasonCode: result?.reasonCode,
      reason: result?.reason ? `REASON: ${result.reason}` : undefined,
    },
  })
}

function createGridFillProcessingFailure({ context,
  executedOrder,
  fill,
  error }) {
  if (error instanceof GridRuntimeError || error instanceof GridCalculationError) {
    return error
  }
  return createGridRuntimeError({
    code: GRID_RUNTIME_ERROR_CODES.FILL_RECONCILIATION_INCOMPLETE,
    message: "Grid could not complete canonical fill accounting or replacement processing.",
    cause: error,
    context: {
      symbol: context.settings.symbol,
      orderId: getGridOrderEventIdentity(executedOrder) ?? null,
      fillId: fill?.id ?? null,
    },
  })
}

function traceGridFillProcessingFailure({
      context,
      executedOrder,
      fill,
      failure,
    }) {
  traceGridOrder({
    context,
    stage: "order_event.failure",
    details: {
      orderId: getGridOrderEventIdentity(executedOrder),
      fillId: fill?.id,
      outcome: "FAILED",
      reasonCode: failure.code,
      reason: `REASON: ${failure.message}`,
      errorCode: failure.code,
      errorName: failure.name,
      errorMessage: failure.message,
      error: failure,
    },
  })
}

async function processOwnedGridOrderEvent({ context,
  executedOrder,
  fill,
  placeOrder,
  processFilledOrderOnce }) {
  const ownership = resolveGridOrderEventOwnership({ context,
    executedOrder })
  if (!ownership) {
    return undefined
  }
  const { orderId,
    orderKey } = ownership
  accumulateFill({
    context,
    orderId,
    fill,
  })
  markFillReconciliationState({
    context,
    orderKey,
    executedOrder,
  })
  if (executedOrder.status !== "FILLED") {
    traceNonTerminalGridOrderEvent({
      context,
      orderKey,
      executedOrder,
    })
    return undefined
  }
  context.pendingFilledOrders.set(orderKey, executedOrder)
  const result = await processFilledOrderOnce({
    context,
    orderKey,
    executedOrder,
    clientOrderId: executedOrder.clientOrderId,
    placeOrder,
  })
  traceProcessedGridOrderEvent({
    context,
    orderKey,
    executedOrder,
    result,
  })
  return result
}

async function observeGridOrderEvent({ context,
  executedOrder,
  fill,
  placeOrder,
  processFilledOrderOnce }) {
  traceGridOrderEventInput({
    context,
    executedOrder,
    fill,
  })
  try {
    return await processOwnedGridOrderEvent({
      context,
      executedOrder,
      fill,
      placeOrder,
      processFilledOrderOnce,
    })
  } catch (error) {
    const failure = createGridFillProcessingFailure({
      context,
      executedOrder,
      fill,
      error,
    })
    traceGridFillProcessingFailure({ context,
      executedOrder,
      fill,
      failure })
    throw failure
  }
}

export function createGridFillManager({ context,
  placeOrder } = {}) {
  const processFilledOrderOnce = createFilledOrderProcessor()
  return Object.freeze({
    observeOrder: (input = {}) => observeGridOrderEvent({
      context,
      executedOrder: input.executedOrder,
      fill: input.fill,
      placeOrder,
      processFilledOrderOnce,
    }),
    processPendingFilledOrders: () => processPendingFilledOrders({
      context,
      placeOrder,
      processFilledOrderOnce,
    }),
  })
}
