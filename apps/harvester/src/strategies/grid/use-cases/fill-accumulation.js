import {
  addDecimal,
  assertDecimalString,
  compareDecimal,
} from "@coinzilla/utils"
import {
  createGridCalculationError,
  GRID_CALCULATION_ERROR_CODES,
} from "../domain/calculation-error.js"
import { resolveGridFillCommissionAccounting } from "./commission-accounting.js"
import { traceGridOrder } from "./trace-order.js"

function addPendingCommission({
    context,
    orderKey,
    fill,
  }) {
  const pendingIds = context.pendingFillIdsByOrder.get(orderKey) ?? new Set()
  pendingIds.add(fill.id)
  context.pendingFillIdsByOrder.set(orderKey, pendingIds)
  context.pendingFillReconciliation.add(orderKey)
}

function removePendingCommission({ context, orderKey, fillId }) {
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

function traceFillInput({
    context,
    orderKey,
    fill,
  }) {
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
}

function traceFillSkipped({
      context,
      orderId,
    }) {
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
}

function traceDuplicateFill({ context, orderKey, fillId }) {
  traceGridOrder({
    context,
    stage: "fill.accumulation.output",
    details: {
      orderId: orderKey,
      fillId,
      outcome: "DUPLICATE_IGNORED",
      reasonCode: "GRID_DUPLICATE_FILL",
      reason: "REASON: This canonical fill identity has already been accumulated for the order.",
    },
  })
}

function deferIncompleteCommission({
      context,
      orderKey,
      fill,
    }) {
  addPendingCommission({
    context,
    orderKey,
    fill,
  })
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
}

function updateAccumulatedFill({
    context,
    orderKey,
    fill,
  }) {
  removePendingCommission({
    context,
    orderKey,
    fillId: fill.id,
  })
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
  const seenFillIds = context.seenFillIds.get(orderKey) ?? new Set()
  seenFillIds.add(fill.id)
  context.seenFillIds.set(orderKey, seenFillIds)
  context.accumulatedFills.set(orderKey, accumulated)
  return {
    quantity,
    commissionAccounting,
  }
}

function traceAccumulatedFill({
    context,
    orderKey,
    fill,
    quantity,
    commissionAccounting,
  }) {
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

export function accumulateFill({ context, orderId, fill }) {
  if (!fill || typeof fill !== "object" || !fill.id) {
    traceFillSkipped({
      context,
      orderId,
    })
    return
  }
  const orderKey = String(orderId)
  traceFillInput({
    context,
    orderKey,
    fill,
  })
  const seenFillIds = context.seenFillIds.get(orderKey)
  if (seenFillIds?.has(fill.id)) {
    traceDuplicateFill({
      context,
      orderKey,
      fillId: fill.id,
    })
    return
  }
  if (fill.commissionStatus !== "COMPLETE") {
    deferIncompleteCommission({
      context,
      orderKey,
      fill,
    })
    return
  }
  const { quantity, commissionAccounting } = updateAccumulatedFill({
    context,
    orderKey,
    fill,
  })
  traceAccumulatedFill({
    context,
    orderKey,
    fill,
    quantity,
    commissionAccounting,
  })
}
