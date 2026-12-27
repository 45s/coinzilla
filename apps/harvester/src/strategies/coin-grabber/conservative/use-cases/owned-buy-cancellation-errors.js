import { createConservativeDurableIntentPublicationError } from "./durable-intent-publication-error.js"
import { HARVESTER_EVENT_NAMES } from "../../../../application/events/event-names.js"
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
  let ownership
  let ownershipLookupStatus
  if (registry && typeof registry.getOwnership === "function") {
    try {
      ownership = registry.getOwnership({
        clientOrderId: order.clientOrderId,
        brokerOrderId: order.brokerOrderId,
      })
    } catch {
      ownershipLookupStatus = "LOOKUP_FAILED"
    }
  }
  return Object.fromEntries(Object.entries({
    component: "ConservativeOrderCancellationWorkflow",
    operation,
    eventName,
    symbol: market.symbol,
    side: order.side,
    clientOrderId: order.clientOrderId,
    brokerOrderId: order.brokerOrderId,
    strategyId: ownership && ownership.strategyId,
    ownershipLookupStatus,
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


export function createOwnedBuyReconciliationError({
  code,
  operation,
  order,
  reasonCode,
  explanation,
  cause,
  state,
  eventName = HARVESTER_EVENT_NAMES.ORDER_CANCEL_FAILED,
} = {}) {
  return createConservativeDurableIntentPublicationError({
    code,
    message: explanation,
    explanation,
    reasonCode,
    context: createCancellationBoundaryContext({
      operation,
      order,
      state,
      eventName,
    }),
    ...(cause === undefined ? {} : { cause }),
  })
}
