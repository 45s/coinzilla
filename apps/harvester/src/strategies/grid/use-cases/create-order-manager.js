import { assertDecimalString,
 compareDecimal } from "@coinzilla/utils"
import { StrategyId } from "../../../shared/domain/strategy-ids.js"
import { resolveGridOrderLevel } from "../domain/calculations.js"
import {
  createGridCalculationError,
  GRID_CALCULATION_ERROR_CODES,
} from "../domain/calculation-error.js"

function getOrderIdentity(order) {
  return order?.brokerOrderId ?? order?.orderId ?? order?.id
}

function validateOrderFinancialValues({ context, price, quantity }) {
  try {
    assertDecimalString({
      value: price,
      field: "price",
    })
    assertDecimalString({
      value: quantity,
      field: "quantity",
    })
  } catch {
    throw createGridCalculationError({
      code: GRID_CALCULATION_ERROR_CODES.INVALID_ORDER_PRICE,
      message: "Grid order price and quantity must be exact decimal strings",
      context: {
        field: "price",
        symbol: context.settings.symbol,
      },
    })
  }
  return compareDecimal({
    left: price,
    right: "0",
  }) > 0 && compareDecimal({
    left: quantity,
    right: "0",
  }) > 0
}

function validateOrderRequest({ context, side, price, quantity, level }) {
  if (context.stopped || context.stopping || context.submissionUnresolved || price === "-1") {
    return false
  }
  if (!validateOrderFinancialValues({
    context,
    price,
    quantity,
  })) {
    return false
  }
  if (side !== "BUY" && side !== "SELL") {
    throw createGridCalculationError({
      code: GRID_CALCULATION_ERROR_CODES.INVALID_ORDER_SIDE,
      message: "Grid order side must be BUY or SELL",
      context: {
        field: "side",
        symbol: context.settings.symbol,
      },
    })
  }
  if (!context.isTradingReady({
    symbol: context.settings.symbol,
    strategyId: StrategyId.GRID,
  })) {
    return false
  }
  if (!level) {
    throw createGridCalculationError({
      code: GRID_CALCULATION_ERROR_CODES.ORDER_LEVEL_NOT_CONFIGURED,
      message: `Price ${price} is not a configured grid level`,
      context: {
        price,
        symbol: context.settings.symbol,
      },
    })
  }
  return true
}

async function submitOrder({ context,
order }) {
  const submission = Promise.resolve().then(() => context.submitLimitOrder({
    strategyId: StrategyId.GRID,
    symbol: context.settings.symbol,
    ...order,
  }))
  context.inFlightSubmissions.add(submission)
  try {
    return await submission
  } finally {
    context.inFlightSubmissions.delete(submission)
  }
}

function recordSubmittedOrder({ context,
level,
side,
price,
quantity,
submitted }) {
  const orderId = getOrderIdentity(submitted)
  const submittedQuantity = submitted.quantity?.amount ?? submitted.quantity ?? quantity
  const submittedPrice = submitted.price?.amount ?? submitted.price ?? price
  if (typeof submittedQuantity !== "string" || typeof submittedPrice !== "string") {
    throw new TypeError("Grid submission port must return exact decimal-string price and quantity values")
  }
  if (orderId === undefined || orderId === null) {
    const error = new TypeError("Submission port must return a broker order identity")
    error.outcomeUnknown = true
    error.clientOrderId = submitted.clientOrderId
    throw error
  }
  level.orders.push({
    settingsId: context.settings.settingsId,
    type: submitted.type ?? "LIMIT",
    side,
    symbol: context.settings.symbol,
    quantity: submittedQuantity,
    price: submittedPrice,
    id: orderId,
    clientOrderId: submitted.clientOrderId,
  })
  context.logger.info({
    message: "Grid order submitted",
    symbol: context.settings.symbol,
    side,
    price,
    orderId,
  })
  return submitted
}

function isExistingOrderFillPending({
  context,
  order,
}) {
  const orderKey = String(order.id)
  return context.pendingFilledOrders.has(orderKey) ||
    context.pendingFillReconciliation.has(orderKey)
}

function resolveDuplicateOrder({
  context,
  key,
  level,
  side,
}) {
  const hasPendingSubmission = context.processing.has(key)
  if (hasPendingSubmission && (side === "BUY" || context.restoring)) {
    return {
      deferred: true,
      reason: "same-side-order-submission-in-flight",
    }
  }
  const existingOrder = level.orders.find((order) => order.side === side)
  if ((side === "BUY" || context.restoring) && existingOrder) {
    if (isExistingOrderFillPending({
      context,
      order: existingOrder,
    })) {
      return {
        deferred: true,
        reason: "existing-order-fill-reconciliation-pending",
      }
    }
    return {
      alreadyPresent: true,
      order: existingOrder,
    }
  }
  return undefined
}

function createUnresolvedSubmissionOrder({
  error,
  side,
  price,
}) {
  const clientOrderId = error.clientOrderId ?? error.order?.clientOrderId
  const brokerOrderId = error.brokerOrderId ?? error.order?.brokerOrderId
  return {
    side,
    price,
    ...(clientOrderId === undefined ? {} : { clientOrderId }),
    ...(brokerOrderId === undefined ? {} : { brokerOrderId }),
  }
}

function handleGridOrderSubmissionFailure({
  context,
  error,
  side,
  price,
}) {
  if (error?.outcomeUnknown === true || /UNKNOWN|UNCONFIRMED/.test(error?.code ?? "")) {
    context.submissionUnresolved = true
    context.unresolvedSubmissionOrder = createUnresolvedSubmissionOrder({
      error,
      side,
      price,
    })
  }
  context.logger.error({
    message: "Grid order submission failed",
    symbol: context.settings.symbol,
    side,
    price,
    error,
  })
}

async function submitAndRecordGridOrder({
  context,
  level,
  side,
  price,
  quantity,
}) {
  try {
    const submitted = await submitOrder({
      context,
      order: {
        side,
        type: "LIMIT",
        price,
        quantity,
        timeInForce: "GTC",
      },
    })
    if (submitted?.deferred === true || submitted?.rejected === true) {
      return undefined
    }
    return recordSubmittedOrder({
      context,
      level,
      side,
      price,
      quantity,
      submitted,
    })
  } catch (error) {
    handleGridOrderSubmissionFailure({
      context,
      error,
      side,
      price,
    })
    return undefined
  }
}

async function placeGridOrder({
  context,
  side,
  price,
  quantity,
}) {
  const level = resolveGridOrderLevel({
    levelsInfo: context.levelsInfo,
    side,
    price,
  })
  const resolvedQuantity = quantity ?? level?.positionSize
  if (!validateOrderRequest({
    context,
    side,
    price,
    quantity: resolvedQuantity,
    level,
  })) {
    return undefined
  }
  const key = `${price}_${side}`
  const duplicate = resolveDuplicateOrder({
    context,
    key,
    level,
    side,
  })
  if (duplicate) {
    return duplicate
  }
  context.processing.add(key)
  try {
    return await submitAndRecordGridOrder({
      context,
      level,
      side,
      price,
      quantity: resolvedQuantity,
    })
  } finally {
    context.processing.delete(key)
  }
}

export function createGridOrderManager({ context } = {}) {
  async function placeOrder({
    side,
    price,
    quantity,
  } = {}) {
    return placeGridOrder({
      context,
      side,
      price,
      quantity,
    })
  }
  return Object.freeze({ placeOrder })
}
