import { createConservativeDurableIntentPublicationError } from "./durable-intent-publication-error.js"
import { getBuyCancellationReasonPrefix } from "./owned-buy-cancellation-reason.js"

function createCancellationBoundaryContext({
  operation,
  order,
  reason,
  state,
  eventName,
} = {}) {
  const symbol = order?.market?.symbol
  const ownership = state?.registry?.getOwnership?.({
    clientOrderId: order?.clientOrderId,
    brokerOrderId: order?.brokerOrderId,
  })
  const context = {
    component: "ConservativeOrderCancellationWorkflow",
    operation,
  }
  if (eventName !== undefined) {
    context.eventName = eventName
  }
  if (symbol !== undefined) {
    context.symbol = symbol
  }
  if (order?.side !== undefined) {
    context.side = order.side
  }
  if (order?.clientOrderId !== undefined) {
    context.clientOrderId = order.clientOrderId
  }
  if (order?.brokerOrderId !== undefined) {
    context.brokerOrderId = order.brokerOrderId
  }
  if (ownership?.strategyId !== undefined) {
    context.strategyId = ownership.strategyId
  }
  if (reason !== undefined) {
    context.intentReason = reason
  }
  return context
}

export function createCancellationBoundaryError({
  code,
  operation,
  order,
  reason,
  reasonSuffix,
  cause,
  explanation,
  state,
  eventName,
} = {}) {
  return createConservativeDurableIntentPublicationError({
    code,
    message: explanation,
    explanation,
    reasonCode: `${getBuyCancellationReasonPrefix({ reason })}_${reasonSuffix}`,
    context: createCancellationBoundaryContext({
      operation,
      order,
      reason,
      state,
      eventName,
    }),
    ...(cause === undefined ? {} : { cause }),
  })
}
