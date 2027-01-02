import {
  createGridRuntimeError,
  GRID_RUNTIME_ERROR_CODES,
} from "../domain/runtime-error.js"
import { getOrderIdentity } from "./grid-order-validation.js"
import { traceGridOrder } from "./trace-order.js"

function createGridAcknowledgementError({
  context,
  code,
  message,
  side,
  price,
  quantity,
  submitted,
}) {
  const error = createGridRuntimeError({
    code,
    message,
    context: {
      symbol: context.settings.symbol,
      side,
      price,
      ...(quantity === undefined ? {} : { quantity }),
      clientOrderId: submitted?.clientOrderId ?? null,
    },
  })
  error.outcomeUnknown = true
  error.clientOrderId = submitted?.clientOrderId
  error.brokerOrderId = submitted?.brokerOrderId
  return error
}

function resolveGridSubmittedOrderDetails({ context,
  submitted,
  side,
  price,
  quantity }) {
  if (!submitted || typeof submitted !== "object" || Array.isArray(submitted)) {
    throw createGridAcknowledgementError({
      context,
      code: GRID_RUNTIME_ERROR_CODES.ORDER_ACKNOWLEDGEMENT_IDENTITY_MISSING,
      message: "Grid submission port returned no broker acknowledgement object; exact reconciliation is required before retrying.",
      side,
      price,
      submitted,
    })
  }
  const orderId = getOrderIdentity(submitted)
  const submittedQuantity = submitted.quantity?.amount ?? submitted.quantity ?? quantity
  const submittedPrice = submitted.price?.amount ?? submitted.price ?? price
  if (typeof submittedQuantity !== "string" || typeof submittedPrice !== "string") {
    throw createGridAcknowledgementError({
      context,
      code: GRID_RUNTIME_ERROR_CODES.ORDER_ACKNOWLEDGEMENT_TERMS_INVALID,
      message: "Grid broker acknowledgement did not contain exact decimal-string price and quantity values.",
      side,
      price,
      quantity: submittedQuantity,
      submitted,
    })
  }
  if (orderId === undefined || orderId === null) {
    throw createGridAcknowledgementError({
      context,
      code: GRID_RUNTIME_ERROR_CODES.ORDER_ACKNOWLEDGEMENT_IDENTITY_MISSING,
      message: "Grid broker acknowledgement did not include a canonical broker order identity; exact reconciliation is required before retrying.",
      side,
      price,
      submitted,
    })
  }
  return {
    orderId,
    submittedQuantity,
    submittedPrice,
  }
}

function createGridOwnedOrderRecord({ context,
  submitted,
  side,
  orderId,
  submittedQuantity,
  submittedPrice }) {
  return {
    settingsId: context.settings.settingsId,
    type: submitted.type ?? "LIMIT",
    side,
    symbol: context.settings.symbol,
    quantity: submittedQuantity,
    price: submittedPrice,
    id: orderId,
    clientOrderId: submitted.clientOrderId,
  }
}

function traceGridAcknowledgedOrder({ context,
  submitted,
  side,
  orderId,
  submittedQuantity,
  submittedPrice,
  price }) {
  traceGridOrder({
    context,
    stage: "order.acknowledgement.output",
    details: {
      side,
      price: submittedPrice,
      quantity: submittedQuantity,
      orderId,
      clientOrderId: submitted.clientOrderId,
      brokerOrderId: submitted.brokerOrderId ?? orderId,
      acknowledged: true,
      outcome: "ACKNOWLEDGED_AND_REGISTERED",
      reasonCode: "GRID_ORDER_ACKNOWLEDGED",
      reason: "REASON: The broker order identity and exact acknowledged terms were validated and the order was registered to its configured Grid level.",
    },
  })
  context.logger.info({
    message: "Grid order submitted",
    symbol: context.settings.symbol,
    side,
    price,
    orderId,
  })
}

function recordSubmittedOrder({ context,
  level,
  side,
  price,
  quantity,
  submitted }) {
  const details = resolveGridSubmittedOrderDetails({
    context,
    submitted,
    side,
    price,
    quantity,
  })
  level.orders.push(createGridOwnedOrderRecord({
    context,
    submitted,
    side,
    ...details,
  }))
  traceGridAcknowledgedOrder({
    context,
    submitted,
    side,
    price,
    ...details,
  })
  return submitted
}


export { recordSubmittedOrder }
