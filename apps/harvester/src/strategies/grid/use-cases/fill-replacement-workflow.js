import { divideDecimal } from "@coinzilla/utils"
import { calculateGridReplacementOrder } from "../domain/calculations.js"
import {
  createGridCalculationError,
  GRID_CALCULATION_ERROR_CODES,
} from "../domain/calculation-error.js"
import { traceGridOrder } from "./trace-order.js"

function matchesOwnedGridOrderIdentity({ order, orderKey, clientOrderId }) {
  if (clientOrderId !== undefined && clientOrderId !== null) {
    return order.clientOrderId === clientOrderId
  }
  return String(order.id) === orderKey
}

export function findOwnedLevel({ context, orderKey, clientOrderId }) {
  return [...context.levelsInfo.values()].find((level) =>
    level.orders.some((order) => matchesOwnedGridOrderIdentity({
      order,
      orderKey,
      clientOrderId,
    })))
}

function findOwnedOrder({ level, orderKey, clientOrderId }) {
  return level?.orders.find((order) => matchesOwnedGridOrderIdentity({
    order,
    orderKey,
    clientOrderId,
  }))
}

export function clearFillState({ context,
orderKey }) {
  context.pendingFilledOrders.delete(orderKey)
  context.pendingFillReconciliation.delete(orderKey)
  context.pendingFillIdsByOrder.delete(orderKey)
  context.accumulatedFills.delete(orderKey)
  context.seenFillIds.delete(orderKey)
}


function resolveGridAccountingValue({ accumulatedValue, orderValue }) {
  return accumulatedValue ?? orderValue?.amount ?? orderValue
}

function resolveGridFilledOrderAccounting({
    executedOrder,
    accumulated,
  }) {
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

function traceGridReplacementPlanInput({
    context,
    ownedOrder,
    executedOrder,
    accumulated,
  }) {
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
}

function traceGridReplacementPlanOutput({
    context,
    executedOrder,
    accounting,
    replacement,
  }) {
  const boundary = replacement.price === "-1"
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
      outcome: boundary ? "BOUNDARY_NO_REPLACEMENT" : "PLANNED",
      reasonCode: boundary ? "GRID_BOUNDARY_LEVEL_REACHED" : "GRID_REPLACEMENT_PLANNED",
      reason: boundary
        ? "REASON: The filled order reached the configured Grid boundary; no replacement order is eligible."
        : "REASON: Replacement terms were calculated from canonical fill notional and actual commission evidence.",
    },
  })
}

function calculateFilledOrderReplacement({ context, ownedOrder, executedOrder, accumulated }) {
  traceGridReplacementPlanInput({
    context,
    ownedOrder,
    executedOrder,
    accumulated,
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
  traceGridReplacementPlanOutput({
    context,
    executedOrder,
    accounting,
    replacement,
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

function isFilledOrderReplacementDeferred(submission) {
  return submission === undefined || submission.deferred === true ||
    submission.rejected === true || submission.unknown === true
}

function getFilledOrderReplacementOutcome({ submission, deferred }) {
  if (submission?.unknown) {
    return "UNKNOWN"
  }
  if (submission?.rejected) {
    return "REJECTED"
  }
  return deferred ? "DEFERRED" : "ACKNOWLEDGED"
}

function getFilledOrderSubmissionReasonCode(submission) {
  return submission?.reasonCode ?? submission?.error?.code
}

function getFilledOrderSubmissionReason(submission) {
  return submission?.reason ?? submission?.error?.message
}

function getFilledOrderSubmissionIdentity(submission) {
  return submission?.brokerOrderId ?? submission?.orderId ?? submission?.id
}

function traceFilledOrderReplacementSubmission({
  context,
  replacement,
  submission,
  deferred,
}) {
  traceGridOrder({
    context,
    stage: "fill.replacement_submission.output",
    details: {
      side: replacement.side,
      price: replacement.price,
      quantity: replacement.quantity,
      outcome: getFilledOrderReplacementOutcome({
        submission,
        deferred,
      }),
      reasonCode: getFilledOrderSubmissionReasonCode(submission),
      reason: getFilledOrderSubmissionReason(submission),
      orderId: getFilledOrderSubmissionIdentity(submission),
      clientOrderId: submission?.clientOrderId,
      brokerOrderId: submission?.brokerOrderId,
      error: submission?.error,
    },
  })
}

function createDeferredFilledOrderReplacement(submission) {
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

async function submitFilledOrderReplacement({ context, placeOrder, replacement }) {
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
  const deferred = isFilledOrderReplacementDeferred(submission)
  traceFilledOrderReplacementSubmission({
    context,
    replacement,
    submission,
    deferred,
  })
  if (deferred) {
    return createDeferredFilledOrderReplacement(submission)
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

export function findOwnedFilledOrderOrClearState({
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

export async function processResolvedFilledOrder({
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


