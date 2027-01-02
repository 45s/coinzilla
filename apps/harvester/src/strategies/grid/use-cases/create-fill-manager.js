import { addDecimal,
 assertDecimalString,
 compareDecimal,
 divideDecimal } from "@coinzilla/utils"
import { calculateGridReplacementOrder } from "../domain/calculations.js"
import {
  createGridCalculationError,
  GRID_CALCULATION_ERROR_CODES,
  GridCalculationError,
} from "../domain/calculation-error.js"
import {
  createGridRuntimeError,
  GRID_RUNTIME_ERROR_CODES,
  GridRuntimeError,
} from "../domain/runtime-error.js"
import { StrategyId } from "../../../shared/domain/strategy-ids.js"
import { traceGridOrder } from "./trace-order.js"

import { accumulateFill } from "./fill-accumulation.js"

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
import {
  clearFillState,
  findOwnedFilledOrderOrClearState,
  processResolvedFilledOrder,
} from "./fill-replacement-workflow.js"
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
  traceGridOrder({
    context,
    stage: "fill.replacement.decision",
    details: {
      orderId: orderKey,
      outcome: result?.unknown ? "UNKNOWN" :
        result?.deferred ? "DEFERRED" : "COMPLETED",
      reasonCode: result?.reasonCode,
      reason: result?.reason ? `REASON: ${result.reason}` : undefined,
    },
  })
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
  if (!ready) return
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
        outcome: result?.unknown ? "UNKNOWN" :
          result?.deferred ? "DEFERRED" : "PROCESSED",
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

export function createGridFillManager({ context,
placeOrder } = {}) {
  const processFilledOrderOnce = createFilledOrderProcessor()

  async function observeOrder({ executedOrder, fill } = {}) {
    traceGridOrder({
      context,
      stage: "order_event.input",
      details: {
        orderId: executedOrder?.orderId ?? executedOrder?.id ??
          executedOrder?.brokerOrderId ?? executedOrder?.clientOrderId,
        clientOrderId: executedOrder?.clientOrderId,
        brokerOrderId: executedOrder?.brokerOrderId,
        side: executedOrder?.side,
        status: executedOrder?.status,
        price: executedOrder?.price?.amount ?? executedOrder?.price,
        executedQuantity: executedOrder?.executedQuantity?.amount ?? executedOrder?.executedQuantity,
        fillId: fill?.id,
        fillQuantity: fill?.quantity?.amount ?? fill?.quantity,
        commission: fill?.commission?.amount ?? fill?.commission,
        commissionStatus: fill?.commissionStatus,
        fillTimestamp: fill?.timestamp,
        orderTimestamp: executedOrder?.updateTime ?? executedOrder?.time ?? executedOrder?.timestamp,
        outcome: "RECEIVED",
      },
    })
    try {
      if (context.stopped || !executedOrder ||
          executedOrder.symbol !== context.settings.symbol) {
        traceGridOrder({
          context,
          stage: "order_event.output",
          details: {
            outcome: "SKIPPED",
            reasonCode: context.stopped ? "GRID_RUNTIME_STOPPED" : "GRID_ORDER_EVENT_SYMBOL_MISMATCH",
            reason: "REASON: The Grid runtime is stopped or the order event does not belong to this configured market.",
          },
        })
        return undefined
      }
      const orderId = executedOrder.orderId ?? executedOrder.id ??
        executedOrder.brokerOrderId ?? executedOrder.clientOrderId
      if (orderId === undefined || orderId === null) {
        traceGridOrder({
          context,
          stage: "order_event.output",
          details: {
            outcome: "SKIPPED",
            reasonCode: "GRID_ORDER_EVENT_IDENTITY_MISSING",
            reason: "REASON: Grid cannot correlate the order event to an owned order without a canonical order identity.",
          },
        })
        return undefined
      }
      const orderKey = String(orderId)
      if (!findOwnedLevel({
        context,
        orderKey,
        clientOrderId: executedOrder.clientOrderId,
      })) {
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
      accumulateFill({ context, orderId, fill })
      markFillReconciliationState({ context, orderKey, executedOrder })
      if (executedOrder.status !== "FILLED") {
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
      traceGridOrder({
        context,
        stage: "order_event.output",
        details: {
          orderId: orderKey,
          status: executedOrder.status,
          outcome: result?.unknown ? "UNKNOWN" :
            result?.deferred ? "DEFERRED" : result?.matched ? "PROCESSED" : "NO_MATCH",
          reasonCode: result?.reasonCode,
          reason: result?.reason ? `REASON: ${result.reason}` : undefined,
        },
      })
      return result
    } catch (error) {
      const failure = error instanceof GridRuntimeError || error instanceof GridCalculationError
        ? error
        : createGridRuntimeError({
            code: GRID_RUNTIME_ERROR_CODES.FILL_RECONCILIATION_INCOMPLETE,
            message: "Grid could not complete canonical fill accounting or replacement processing.",
            cause: error,
            context: {
              symbol: context.settings.symbol,
              orderId: executedOrder?.orderId ?? executedOrder?.id ??
                executedOrder?.brokerOrderId ?? executedOrder?.clientOrderId ?? null,
              fillId: fill?.id ?? null,
            },
          })
      traceGridOrder({
        context,
        stage: "order_event.failure",
        details: {
          orderId: executedOrder?.orderId ?? executedOrder?.id ??
            executedOrder?.brokerOrderId ?? executedOrder?.clientOrderId,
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
      throw failure
    }
  }
  return Object.freeze({
    observeOrder,
    processPendingFilledOrders: () => processPendingFilledOrders({
      context,
      placeOrder,
      processFilledOrderOnce,
    }),
  })
}
