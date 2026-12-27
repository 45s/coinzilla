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
  return {
    component: "ConservativeOrderCancellationWorkflow",
    operation,
    ...(eventName === undefined ? {} : { eventName }),
    ...(symbol === undefined ? {} : { symbol }),
    ...(order?.side === undefined ? {} : { side: order.side }),
    ...(order?.clientOrderId === undefined ? {} : { clientOrderId: order.clientOrderId }),
    ...(order?.brokerOrderId === undefined ? {} : { brokerOrderId: order.brokerOrderId }),
    ...(ownership?.strategyId === undefined ? {} : { strategyId: ownership.strategyId }),
    ...(reason === undefined ? {} : { intentReason: reason }),
  }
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
