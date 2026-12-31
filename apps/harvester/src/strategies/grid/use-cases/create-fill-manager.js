import { addDecimal,
 assertDecimalString,
 compareDecimal } from "@coinzilla/utils"
import { calculateGridReplacementOrder } from "../domain/calculations.js"
import {
  createGridCalculationError,
  GRID_CALCULATION_ERROR_CODES,
} from "../domain/calculation-error.js"
import { StrategyId } from "../../../shared/domain/strategy-ids.js"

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

function sumBaseCommission(fill) {
  const baseAssetId = fill.market?.baseAsset?.id
  if (!baseAssetId) {
    return "0"
  }
  let total = "0"
  for (const commission of fill.commissions ?? []) {
    if (commission?.amount?.asset?.id !== baseAssetId) {
      continue
    }
    const { amount } = commission.amount
    try {
      assertDecimalString({
        value: amount,
        field: "commission",
      })
    } catch {
      throw createGridCalculationError({
        code: GRID_CALCULATION_ERROR_CODES.INVALID_ORDER_COMMISSION,
        message: "Grid requires valid exact base-asset commission amounts",
        context: { field: "commission" },
      })
    }
    if (compareDecimal({
      left: amount,
      right: "0",
    }) < 0) {
      throw createGridCalculationError({
        code: GRID_CALCULATION_ERROR_CODES.INVALID_ORDER_COMMISSION,
        message: "Grid requires valid base-asset commission amounts",
        context: { field: "commission" },
      })
    }
    total = addDecimal({
      left: total,
      right: amount,
    })
  }
  return total
}

function validateFillQuantity(quantity) {
  validateFillQuantity(quantity)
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
    return
  }
  const orderKey = String(orderId)
  if (fill.commissionStatus !== undefined && fill.commissionStatus !== "COMPLETE") {
    addPendingCommission({ context,
    orderKey,
    fill })
    return
  }
  removePendingCommission({ context,
  orderKey,
  fillId: fill.id })
  const seenFillIds = context.seenFillIds.get(orderKey) ?? new Set()
  if (seenFillIds.has(fill.id)) {
    return
  }
  const quantity = resolveCanonicalFillQuantity(fill)
  const accumulated = context.accumulatedFills.get(orderKey) ?? {
    quantity: "0",
    commission: "0",
  }
  accumulated.quantity = addDecimal({
    left: accumulated.quantity,
    right: quantity,
  })
  accumulated.commission = addDecimal({
    left: accumulated.commission,
    right: sumBaseCommission(fill),
  })
  seenFillIds.add(fill.id)
  context.seenFillIds.set(orderKey,
  seenFillIds)
  context.accumulatedFills.set(orderKey,
  accumulated)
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
    return { matched: true,
    deferred: true }
  }
  return undefined
}

function calculateFilledOrderReplacement({ context,
ownedOrder,
executedOrder,
accumulated }) {
  const quantity = executedOrder.executedQuantity?.amount ??
    executedOrder.executedQuantity ?? accumulated?.quantity ??
    executedOrder.quantity?.amount ?? executedOrder.quantity
  const commission = accumulated?.commission ?? executedOrder.commission ?? "0"
  if (typeof quantity !== "string" || typeof commission !== "string") {
    throw createGridCalculationError({
      code: GRID_CALCULATION_ERROR_CODES.INVALID_ORDER_QUANTITY,
      message: "Grid fill quantity and commission must be exact decimal strings",
      context: { field: "quantity" },
    })
  }
  const replacement = calculateGridReplacementOrder({
    executedOrder: {
      side: executedOrder.side,
      price: ownedOrder.price,
      quantity,
      commission,
      orderId: executedOrder.orderId ?? executedOrder.id,
    },
    settings: context.settings,
    logger: context.logger,
  })
  return { quantity,
  replacement }
}

function finalizeFilledOrder({
  context,
  ownedLevel,
  ownedOrder,
  orderKey,
  clientOrderId,
  executedOrder,
  quantity,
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
    price: ownedOrder.price,
    quantity,
    interval: context.settings.interval,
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
  ownedOrder,
  orderKey,
  clientOrderId,
  executedOrder,
  quantity,
  replacement,
}) {
  finalizeFilledOrder({
    context,
    ownedLevel,
    ownedOrder,
    orderKey,
    clientOrderId,
    executedOrder,
    quantity,
  })
  return {
    matched: true,
    boundary: true,
    replacement,
  }
}

async function submitFilledOrderReplacement({
    placeOrder,
    replacement,
  }) {
  const submission = await placeOrder(replacement)
  if (submission === undefined || submission.deferred === true || submission.rejected === true) {
    return {
      matched: true,
      deferred: true,
      reason: submission?.reason ?? "replacement-submission-not-acknowledged",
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
  ownedOrder,
  orderKey,
  clientOrderId,
  executedOrder,
  quantity,
  result,
}) {
  finalizeFilledOrder({
    context,
    ownedLevel,
    ownedOrder,
    orderKey,
    clientOrderId,
    executedOrder,
    quantity,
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
  const { quantity, replacement } = calculateFilledOrderReplacement({
    context,
    ownedOrder,
    executedOrder,
    accumulated: context.accumulatedFills.get(orderKey),
  })
  if (replacement.price === "-1") {
    return finalizeBoundaryFilledOrder({
      context,
      ownedLevel,
      ownedOrder,
      orderKey,
      clientOrderId,
      executedOrder,
      quantity,
      replacement,
    })
  }
  const result = await submitFilledOrderReplacement({
    placeOrder,
    replacement,
  })
  if (result.deferred) {
    return result
  }
  return finalizeSubmittedFilledOrder({
    context,
    ownedLevel,
    ownedOrder,
    orderKey,
    clientOrderId,
    executedOrder,
    quantity,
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
    return deferred
  }
  const ownedOrderState = findOwnedFilledOrderOrClearState({
    context,
    orderKey,
    clientOrderId,
  })
  if (!ownedOrderState) {
    return undefined
  }
  return processResolvedFilledOrder({
    context,
    orderKey,
    executedOrder,
    clientOrderId,
    placeOrder,
    ownedOrderState,
  })
}

async function processPendingFilledOrders({ context,
placeOrder,
processFilledOrderOnce }) {
  if (!context.isTradingReady({
    symbol: context.settings.symbol,
    strategyId: StrategyId.GRID,
  })) {
    return
  }
  for (const [orderKey,
  executedOrder] of context.pendingFilledOrders) {
    await processFilledOrderOnce({
      context,
      orderKey,
      executedOrder,
      clientOrderId: executedOrder.clientOrderId,
      placeOrder,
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

  async function observeOrder({ executedOrder,
  fill } = {}) {
    if (context.stopped || !executedOrder ||
        executedOrder.symbol !== context.settings.symbol) {
      return undefined
    }
    const orderId = executedOrder.orderId ?? executedOrder.id ??
      executedOrder.brokerOrderId ?? executedOrder.clientOrderId
    if (orderId === undefined || orderId === null) {
      return undefined
    }
    const orderKey = String(orderId)
    if (!findOwnedLevel({
      context,
      orderKey,
      clientOrderId: executedOrder.clientOrderId,
    })) {
      return undefined
    }
    accumulateFill({ context,
    orderId,
    fill })
    markFillReconciliationState({ context,
    orderKey,
    executedOrder })
    if (executedOrder.status !== "FILLED") {
      return undefined
    }
    context.pendingFilledOrders.set(orderKey,
    executedOrder)
    return processFilledOrderOnce({
      context,
      orderKey,
      executedOrder,
      clientOrderId: executedOrder.clientOrderId,
      placeOrder,
    })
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
