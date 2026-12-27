import { createConservativeDurableIntentPublicationError } from "./durable-intent-publication-error.js"
import { getBuyCancellationReasonPrefix } from "./owned-buy-cancellation-reason.js"

function createCancellationBoundaryContext({
  operation,
  order: inputOrder,
  reason,
  state,
  eventName,
} = {}) {
  const order = inputOrder || {}
  const market = order.market || {}
  const registry = state && state.registry
  const ownership = registry && typeof registry.getOwnership === "function"
    ? registry.getOwnership({
      clientOrderId: order.clientOrderId,
      brokerOrderId: order.brokerOrderId,
    })
    : undefined
  return Object.fromEntries(Object.entries({
    component: "ConservativeOrderCancellationWorkflow",
    operation,
    eventName,
    symbol: market.symbol,
    side: order.side,
    clientOrderId: order.clientOrderId,
    brokerOrderId: order.brokerOrderId,
    strategyId: ownership && ownership.strategyId,
    intentReason: reason,
  }).filter(([, value]) => value !== undefined))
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
