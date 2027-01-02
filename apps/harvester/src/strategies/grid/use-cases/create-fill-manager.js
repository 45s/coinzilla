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
import { resolveGridFillCommissionAccounting } from "./commission-accounting.js"
import { traceGridOrder } from "./trace-grid-order.js"

function addPendingCommission({ context,
orderKey,
fill }) {
  const pendingIds = context.pendingFillIdsByOrder.get(orderKey) ?? new Set()
  pendingIds.add(fill.id)
  context.pendingFillIdsByOrder.set(orderKey,
  pendingIds)
  context.pendingFillReconciliation.add(orderKey)
}

function removePendingCommission({ context,
orderKey,
fillId }) {
  const pendingIds = context.pendingFillIdsByOrder.get(orderKey)
  if (!pendingIds?.has(fillId)) {
    return
  }
  pendingIds.delete(fillId)
  if (pendingIds.size === 0) {
    context.pendingFillIdsByOrder.delete(orderKey)
  }
}

function resolveCanonicalFillQuantity(fill) {
  const quantity = fill.quantity?.amount ?? fill.quantity ?? "0"
  try {
    assertDecimalString({
      value: quantity,
      field: "quantity",
    })
  } catch {
    throw createGridCalculationError({
      code: GRID_CALCULATION_ERROR_CODES.INVALID_ORDER_QUANTITY,
      message: "Grid requires positive canonical fill quantity",
      context: { field: "quantity" },
    })
  }
  if (compareDecimal({
    left: quantity,
    right: "0",
  }) <= 0) {
    throw createGridCalculationError({
      code: GRID_CALCULATION_ERROR_CODES.INVALID_ORDER_QUANTITY,
      message: "Grid requires positive canonical fill quantity",
      context: { field: "quantity" },
    })
  }
  return quantity
}

function accumulateFill({ context,
orderId,
fill }) {
  if (!fill || typeof fill !== "object" || !fill.id) {
    traceGridOrder({
      context,
      stage: "fill.accumulation.skipped",
      details: {
        orderId: String(orderId),
        outcome: "SKIPPED",
        reasonCode: "GRID_FILL_IDENTITY_MISSING",
        reason: "REASON: Fill accumulation requires a canonical fill identity.",
      },
    })
    return
  }
  const orderKey = String(orderId)
  traceGridOrder({
    context,
    stage: "fill.accumulation.input",
    details: {
      orderId: orderKey,
      fillId: fill.id,
      fillQuantity: fill.quantity?.amount ?? fill.quantity,
      quoteQuantity: fill.quoteQuantity?.amount ?? fill.quoteQuantity,
      commission: fill.commission?.amount ?? fill.commission,
      quoteCommission: fill.quoteCommission?.amount ?? fill.quoteCommission,
      commissionAsset: fill.commissionAsset?.code ?? fill.commissionAsset,
      commissionStatus: fill.commissionStatus,
      fillTimestamp: fill.timestamp,
      outcome: "RECEIVED",
    },
  })
  const seenFillIds = context.seenFillIds.get(orderKey) ?? new Set()
  if (seenFillIds.has(fill.id)) {
    traceGridOrder({
      context,
      stage: "fill.accumulation.output",
      details: {
        orderId: orderKey,
        fillId: fill.id,
        outcome: "DUPLICATE_IGNORED",
        reasonCode: "GRID_DUPLICATE_FILL",
        reason: "REASON: This canonical fill identity has already been accumulated for the order.",
      },
    })
    return
  }
  if (fill.commissionStatus !== "COMPLETE") {
    addPendingCommission({ context,
    orderKey,
    fill })
    traceGridOrder({
      context,
      stage: "fill.accumulation.output",
      details: {
        orderId: orderKey,
        fillId: fill.id,
        outcome: "WAIT",
        reasonCode: "GRID_FILL_COMMISSION_INCOMPLETE",
        reason: "REASON: Canonical fill commission evidence is incomplete; replacement planning is deferred until reconciliation.",
      },
    })
    return
  }
  removePendingCommission({ context,
  orderKey,
  fillId: fill.id })
  const quantity = resolveCanonicalFillQuantity(fill)
  const commissionAccounting = resolveGridFillCommissionAccounting(fill)
  const accumulated = context.accumulatedFills.get(orderKey) ?? {
    quantity: "0",
    quoteQuantity: "0",
    commission: "0",
    quoteCommission: "0",
  }
  accumulated.quantity = addDecimal({
    left: accumulated.quantity,
    right: quantity,
  })
  accumulated.quoteQuantity = addDecimal({
    left: accumulated.quoteQuantity,
    right: commissionAccounting.quoteQuantity,
  })
  accumulated.commission = addDecimal({
    left: accumulated.commission,
    right: commissionAccounting.baseCommission,
  })
  accumulated.quoteCommission = addDecimal({
    left: accumulated.quoteCommission,
    right: commissionAccounting.quoteCommission,
  })
  seenFillIds.add(fill.id)
  context.seenFillIds.set(orderKey,
  seenFillIds)
  context.accumulatedFills.set(orderKey,
  accumulated)
  traceGridOrder({
    context,
    stage: "fill.accumulation.output",
    details: {
      orderId: orderKey,
      fillId: fill.id,
      fillQuantity: quantity,
      quoteQuantity: commissionAccounting.quoteQuantity,
      commission: commissionAccounting.baseCommission,
      quoteCommission: commissionAccounting.quoteCommission,
      outcome: "ACCUMULATED",
      reasonCode: "GRID_CANONICAL_FILL_ACCUMULATED",
      reason: "REASON: Complete canonical fill quantity, quote notional and commission evidence was added exactly once.",
    },
  })
}

function findOwnedLevel({ context,
orderKey,
clientOrderId }) {
  return [...context.levelsInfo.values()].find((level) =>
    level.orders.some((order) =>
      String(order.id) === orderKey ||
      (clientOrderId !== undefined && order.clientOrderId === clientOrderId)))
}

function findOwnedOrder({ level,
orderKey,
clientOrderId }) {
  return level?.orders.find((order) =>
    String(order.id) === orderKey ||
    (clientOrderId !== undefined && order.clientOrderId === clientOrderId))
}

function clearFillState({ context,
orderKey }) {
  context.pendingFilledOrders.delete(orderKey)
  context.pendingFillReconciliation.delete(orderKey)
  context.pendingFillIdsByOrder.delete(orderKey)
  context.accumulatedFills.delete(orderKey)
  context.seenFillIds.delete(orderKey)
}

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
function resolveGridAccountingValue({ accumulatedValue, orderValue }) {
  return accumulatedValue ?? orderValue?.amount ?? orderValue
}

function resolveGridFilledOrderAccounting({ executedOrder, accumulated }) {
  const accounting = {
    quantity: resolveGridAccountingValue({
      accumulatedValue: accumulated?.quantity,
      orderValue: executedOrder.executedQuantity ?? executedOrder.quantity,
    }),
    commission: accumulated?.commission ?? executedOrder.commission ?? "0",
    quoteCommission: accumulated?.quoteCommission ?? executedOrder.quoteCommission ?? "0",
    quoteQuantity: resolveGridAccountingValue({
      accumulatedValue: accumulated?.quoteQuantity,
      orderValue: executedOrder.quoteQuantity,
    }),
  }
  if (Object.values(accounting).some((value) => typeof value !== "string")) {
    throw createGridCalculationError({
      code: GRID_CALCULATION_ERROR_CODES.INVALID_ORDER_QUANTITY,
      message: "Grid fill quantity and commission must be exact decimal strings",
      context: { field: "quantity" },
    })
  }
  return {
    ...accounting,
    executionPrice: divideDecimal({
      left: accounting.quoteQuantity,
      right: accounting.quantity,
      scale: 36,
      rounding: "toward-zero",
    }),
  }
}

function calculateFilledOrderReplacement({ context, ownedOrder, executedOrder, accumulated }) {
  traceGridOrder({
    context,
    stage: "fill.replacement_plan.input",
    details: {
      orderId: executedOrder.orderId ?? executedOrder.id,
      side: executedOrder.side,
      price: ownedOrder.price,
      executedQuantity: executedOrder.executedQuantity?.amount ?? executedOrder.executedQuantity,
      accumulatedQuantity: accumulated?.quantity,
      accumulatedQuoteQuantity: accumulated?.quoteQuantity,
      commission: accumulated?.commission,
      quoteCommission: accumulated?.quoteCommission,
      makerRate: context.settings.fees?.makerRate,
      takerRate: context.settings.fees?.takerRate,
      outcome: "PLANNING",
    },
  })
  const accounting = resolveGridFilledOrderAccounting({
    executedOrder,
    accumulated,
  })
  const replacement = calculateGridReplacementOrder({
    executedOrder: {
      side: executedOrder.side,
      price: ownedOrder.price,
      quantity: accounting.quantity,
      commission: accounting.commission,
      quoteCommission: accounting.quoteCommission,
      quoteQuantity: accounting.quoteQuantity,
      orderId: executedOrder.orderId ?? executedOrder.id,
    },
    settings: context.settings,
    logger: context.logger,
  })
  traceGridOrder({
    context,
    stage: "fill.replacement_plan.output",
    details: {
      orderId: executedOrder.orderId ?? executedOrder.id,
      side: replacement.side,
      price: replacement.price,
      quantity: replacement.quantity,
      fillQuantity: accounting.quantity,
      quoteQuantity: accounting.quoteQuantity,
      commission: accounting.commission,
      quoteCommission: accounting.quoteCommission,
      makerRate: context.settings.fees?.makerRate,
      takerRate: context.settings.fees?.takerRate,
      replacementPrice: replacement.price,
      replacementQuantity: replacement.quantity,
      outcome: replacement.price === "-1" ? "BOUNDARY_NO_REPLACEMENT" : "PLANNED",
      reasonCode: replacement.price === "-1" ? "GRID_BOUNDARY_LEVEL_REACHED" : "GRID_REPLACEMENT_PLANNED",
      reason: replacement.price === "-1"
        ? "REASON: The filled order reached the configured Grid boundary; no replacement order is eligible."
        : "REASON: Replacement terms were calculated from canonical fill notional and actual commission evidence.",
    },
  })
  return {
    ...accounting,
    replacement,
  }
}

function finalizeFilledOrder({
  context,
  ownedLevel,
  orderKey,
  clientOrderId,
  executedOrder,
  quantity,
  commission,
  quoteCommission,
  quoteQuantity,
  executionPrice,
}) {
  ownedLevel.orders = ownedLevel.orders.filter((order) =>
    String(order.id) !== orderKey &&
    (clientOrderId === undefined || order.clientOrderId !== clientOrderId))
  clearFillState({
    context,
    orderKey,
  })
  context.stats.update({
    side: executedOrder.side,
    price: executionPrice,
    quantity,
    quoteQuantity,
    interval: context.settings.interval,
    baseCommission: commission,
    quoteCommission,
  })
}

function resolveOwnedFilledOrder({
  context,
  orderKey,
  clientOrderId,
}) {
  const ownedLevel = findOwnedLevel({
    context,
    orderKey,
    clientOrderId,
  })
  const ownedOrder = findOwnedOrder({
    level: ownedLevel,
    orderKey,
    clientOrderId,
  })
  return {
    ownedLevel,
    ownedOrder,
  }
}

function finalizeBoundaryFilledOrder({
  context,
  ownedLevel,
  orderKey,
  clientOrderId,
  executedOrder,
  quantity,
  commission,
  quoteCommission,
  quoteQuantity,
  executionPrice,
  replacement,
}) {
  finalizeFilledOrder({
    context,
    ownedLevel,
    orderKey,
    clientOrderId,
    executedOrder,
    quantity,
    commission,
    quoteCommission,
    quoteQuantity,
    executionPrice,
  })
  return {
    matched: true,
    boundary: true,
    replacement,
  }
}

async function submitFilledOrderReplacement({
    context,
    placeOrder,
    replacement,
  }) {
  traceGridOrder({
    context,
    stage: "fill.replacement_submission.input",
    details: {
      side: replacement.side,
      price: replacement.price,
      quantity: replacement.quantity,
      outcome: "DISPATCHING",
    },
  })
  const submission = await placeOrder(replacement)
  const deferred = submission === undefined || submission.deferred === true ||
    submission.rejected === true || submission.unknown === true
  traceGridOrder({
    context,
    stage: "fill.replacement_submission.output",
    details: {
      side: replacement.side,
      price: replacement.price,
      quantity: replacement.quantity,
      outcome: submission?.unknown ? "UNKNOWN" :
        submission?.rejected ? "REJECTED" :
          deferred ? "DEFERRED" : "ACKNOWLEDGED",
      reasonCode: submission?.reasonCode ?? submission?.error?.code,
      reason: submission?.reason ?? submission?.error?.message,
      orderId: submission?.brokerOrderId ?? submission?.orderId ?? submission?.id,
      clientOrderId: submission?.clientOrderId,
      brokerOrderId: submission?.brokerOrderId,
      error: submission?.error,
    },
  })
  if (deferred) {
    return {
      matched: true,
      deferred: true,
      unknown: submission?.unknown === true,
      rejected: submission?.rejected === true,
      reasonCode: submission?.reasonCode ?? submission?.error?.code,
      reason: submission?.reason ?? submission?.error?.message ??
        "replacement-submission-not-acknowledged",
    }
  }
  return {
    matched: true,
    replacement,
  }
}

function finalizeSubmittedFilledOrder({
  context,
  ownedLevel,
  orderKey,
  clientOrderId,
  executedOrder,
  quantity,
  commission,
  quoteCommission,
  quoteQuantity,
  executionPrice,
  result,
}) {
  finalizeFilledOrder({
    context,
    ownedLevel,
    orderKey,
    clientOrderId,
    executedOrder,
    quantity,
    commission,
    quoteCommission,
    quoteQuantity,
    executionPrice,
  })
  return result
}

function findOwnedFilledOrderOrClearState({
  context,
  orderKey,
  clientOrderId,
}) {
  const ownedOrderState = resolveOwnedFilledOrder({
    context,
    orderKey,
    clientOrderId,
  })
  if (ownedOrderState.ownedLevel && ownedOrderState.ownedOrder) {
    return ownedOrderState
  }
  clearFillState({
    context,
    orderKey,
  })
  return undefined
}

async function processResolvedFilledOrder({
  context,
  orderKey,
  executedOrder,
  clientOrderId,
  placeOrder,
  ownedOrderState,
}) {
  const { ownedLevel, ownedOrder } = ownedOrderState
  const { quantity, commission, quoteCommission, quoteQuantity, executionPrice, replacement } = calculateFilledOrderReplacement({
    context,
    ownedOrder,
    executedOrder,
    accumulated: context.accumulatedFills.get(orderKey),
  })
  if (replacement.price === "-1") {
    return finalizeBoundaryFilledOrder({
      context,
      ownedLevel,
      orderKey,
      clientOrderId,
      executedOrder,
      quantity,
      commission,
      quoteCommission,
      quoteQuantity,
      executionPrice,
      replacement,
    })
  }
  const result = await submitFilledOrderReplacement({
    context,
    placeOrder,
    replacement,
  })
  if (result.deferred) {
    return result
  }
  return finalizeSubmittedFilledOrder({
    context,
    ownedLevel,
    orderKey,
    clientOrderId,
    executedOrder,
    quantity,
    commission,
    quoteCommission,
    quoteQuantity,
    executionPrice,
    result,
  })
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
