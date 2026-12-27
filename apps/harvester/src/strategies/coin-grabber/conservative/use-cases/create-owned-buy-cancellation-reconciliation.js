import { toResult } from "@coinzilla/utils"
import { HARVESTER_EVENT_NAMES } from "../../../../application/events/event-names.js"
import { mapOrderCancellationRequestedData } from "../../../../application/events/lifecycle-event-dtos.js"
import { getConservativeOwnedActiveOrders } from "./create-strategy-safety-pause-workflow.js"
import { StrategyId } from "../../../../shared/domain/strategy-ids.js"
import {
  CONSERVATIVE_DURABLE_INTENT_ERROR_CODES,
  ConservativeDurableIntentPublicationError,
  createConservativeDurableIntentPublicationError,
} from "./durable-intent-publication-error.js"
import { reconcileOwnedBuyCancellationFillsInternal } from "./create-owned-buy-cancellation-fill-reconciliation.js"
import {
  applyOwnedBuyCancellationToRegistry,
  validateOwnedBuyCancellationResponse,
} from "./create-owned-buy-cancellation-response-reconciliation.js"
export {
  applyOwnedBuyCancellationToRegistry,
  validateOwnedBuyCancellationResponse,
}
export { matchesOwnedBuyExecutionIdentity } from "./create-owned-buy-cancellation-fill-reconciliation.js"

const RECONCILIATION_REQUIRED_BUY_STATUSES = new Set([
  "UNKNOWN",
  "SUBMISSION_UNKNOWN",
  "PENDING",
  "PENDING_SUBMISSION",
  "CANCEL_PENDING",
  "CANCEL_UNKNOWN",
])

const CANCELLABLE_BUY_STATUSES = new Set([
  "OPEN",
  "NEW",
  "PARTIALLY_FILLED",
  "PARTIAL",
])

export function getUnknownOwnedBuyOrders({
                                           state,
                                           symbol,
                                           strategyId,
                                         } = {}) {
  return (state.registry.orders ?? []).filter((order) => {
    const ownership = state.registry.getOwnership({
      clientOrderId: order.clientOrderId,
      brokerOrderId: order.brokerOrderId,
    })
    return order.side === "BUY" &&
      RECONCILIATION_REQUIRED_BUY_STATUSES.has(order.status) &&
      (strategyId === undefined || ownership?.strategyId === strategyId) &&
      (symbol === undefined || order.market?.symbol === symbol)
  })
}

export function getActiveBuyOrdersToCancel({
                                             state,
                                             onlySymbol,
                                             strategyId,
                                           }) {
  const activeOrders = strategyId
    ? state.registry.getActiveOrders().filter((order) => {
      const ownership = state.registry.getOwnership({
        clientOrderId: order.clientOrderId,
        brokerOrderId: order.brokerOrderId,
      })
      return ownership?.strategyId === strategyId &&
        (onlySymbol === undefined || order.market?.symbol === onlySymbol)
    })
    : getConservativeOwnedActiveOrders({
      state,
      symbol: onlySymbol,
    })
  return activeOrders.filter((order) =>
    order.side === "BUY" &&
    CANCELLABLE_BUY_STATUSES.has(order.status))
}

export function createBuyCancellationFailure({
                                               error,
                                               errors,
                                               pauseReason,
                                               explanation,
                                             }) {
  const reason = explanation ?? error?.explanation ??
    `REASON: BUY cancellation was blocked because its required pre-broker safety step failed: ${error?.message ?? "failure detail unavailable"}`
  return {
    ...toResult({
      errors: errors ?? [error],
    }),
    ...(pauseReason === undefined ? {} : {
      pauseReason,
      reasonCode: pauseReason,
    }),
    explanation: reason,
  }
}

function createDurableIntentFailure({
                                      intent,
                                      order,
                                      reason,
                                      reasonCode,
                                    }) {
  const { market: { symbol } } = order
  const underlyingError = intent.errors?.[0]
  const explanation = underlyingError?.explanation ??
    `REASON: The durable cancellation intent for ${symbol} was not acknowledged; broker cancellation was not attempted.`
  const error = underlyingError instanceof ConservativeDurableIntentPublicationError
    ? underlyingError
    : createConservativeDurableIntentPublicationError({
      code: underlyingError
        ? CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.JOURNAL_FLUSH_FAILED
        : CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.JOURNAL_ACKNOWLEDGEMENT_MISSING,
      message: explanation,
      explanation,
      reasonCode,
      context: {
        eventName: HARVESTER_EVENT_NAMES.ORDER_CANCELLATION_REQUESTED,
        symbol,
        side: order.side,
        clientOrderId: order.clientOrderId,
        ...(order.brokerOrderId === undefined ? {} : { brokerOrderId: order.brokerOrderId }),
        strategyId: StrategyId.COIN_GRABBER,
        intentReason: reason,
      },
      ...(underlyingError === undefined ? {} : { cause: underlyingError }),
    })
  return {
    error,
    explanation,
  }
}

export async function prepareOwnedBuyCancellation({
                                                    context,
                                                    order,
                                                    reason,
                                                    reasonPrefix,
                                                    pauseOnFailure,
                                                  }) {
  const { market: { symbol } } = order
  const eligibility = await context.ensureCancellationEligible({
    symbol,
    order,
    reason: `${reasonPrefix}_BUY_CANCELLATION_INELIGIBLE`,
    pauseOnFailure,
  })
  if (!eligibility.ok) {
    const reasonCode = `${reasonPrefix}_BUY_CANCELLATION_INELIGIBLE`
    const explanation = eligibility.errors?.[0]?.explanation ??
      `REASON: BUY cancellation for ${symbol} was blocked because cancellation eligibility was not proven.`
    return {
      ...eligibility,
      pauseReason: reasonCode,
      reasonCode,
      explanation,
    }
  }
  const reasonCode = `${reasonPrefix}_BUY_CANCEL_INTENT_NOT_DURABLE`
  const intent = await context.publishDurableIntent({
    eventName: HARVESTER_EVENT_NAMES.ORDER_CANCELLATION_REQUESTED,
    reasonCode,
    dataResult: mapOrderCancellationRequestedData({
      order,
      reason,
    }),
  })
  if (intent.ok) {
    return undefined
  }
  const { error, explanation } = createDurableIntentFailure({
    intent,
    order,
    reason,
    reasonCode,
  })
  if (pauseOnFailure) {
    await context.pause({
      symbol,
      reason: reasonCode,
      reasonCode,
      explanation,
      error,
    })
  }
  return createBuyCancellationFailure({
    error,
    errors: [error],
    pauseReason: reasonCode,
    explanation,
  })
}

export async function invokeOwnedBuyCancellation({
                                                   context,
                                                   order,
                                                   reason,
                                                   reasonPrefix,
                                                   pauseOnFailure,
                                                 }) {
  try {
    return await context.cancelOrderWithOperationalState({
      order,
      reason,
    })
  } catch (error) {
    return context.markCancellationUnknown({
      symbol: order.market.symbol,
      order,
      reason: `${reasonPrefix  }_BUY_CANCELLATION_UNCONFIRMED`,
      error,
      pauseOnFailure,
    })
  }
}

export async function reconcileOwnedBuyCancellationFills(input = {}) {
  return reconcileOwnedBuyCancellationFillsInternal({
    ...input,
    createFailure: createBuyCancellationFailure,
  })
}

function isAlreadyTerminalCancellationRace(status) {
  return ["FILLED", "REJECTED", "EXPIRED", "EXPIRED_IN_MATCH"].includes(status)
}

function createCancellationInterruptedError({
                                              reconciledOrder,
                                              reasonPrefix,
                                              fills,
                                            }) {
  const reasonCode = `${reasonPrefix}_BUY_CANCELLATION_INTERRUPTED_BY_${reconciledOrder.status}`
  const explanation = reconciledOrder.status === "FILLED"
    ? `REASON: BUY cancellation for ${reconciledOrder.market.symbol} was superseded by a broker-confirmed fill; ${fills.data?.reconciled ?? 0} fill(s) were reconciled, so the order is not reported as cancelled and shutdown proceeds from the updated inventory.`
    : `REASON: BUY cancellation for ${reconciledOrder.market.symbol} was unnecessary because the broker confirmed terminal state ${reconciledOrder.status}; the order is no longer active and is not reported as cancelled.`
  return createConservativeDurableIntentPublicationError({
    code: CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.BROKER_CANCELLATION_INTERRUPTED_BY_ORDER_STATE,
    message: explanation,
    explanation,
    reasonCode,
    context: {
      component: "ConservativeOrderCancellationWorkflow",
      operation: "publish-owned-buy-cancellation-result",
      eventName: HARVESTER_EVENT_NAMES.ORDER_CANCEL_FAILED,
      symbol: reconciledOrder.market.symbol,
      side: reconciledOrder.side,
      clientOrderId: reconciledOrder.clientOrderId,
      ...(reconciledOrder.brokerOrderId === undefined ? {} : { brokerOrderId: reconciledOrder.brokerOrderId }),
      strategyId: StrategyId.COIN_GRABBER,
      orderStatus: reconciledOrder.status,
    },
  })
}

export function publishOwnedBuyCancellationResult({
                                                    context,
                                                    reconciledOrder,
                                                    fills,
                                                    reasonPrefix,
                                                  }) {
  if (reconciledOrder.status === "CANCELED") {
    context.publishOrderCancelled({ order: reconciledOrder })
    return toResult({
      data: {
        canceled: 1,
        reconciled: fills.data?.reconciled ?? 0,
      },
    })
  }
  const error = createCancellationInterruptedError({
    reconciledOrder,
    reasonPrefix,
    fills,
  })
  context.publishOrderCancelFailed({
    order: reconciledOrder,
    outcome: `${reconciledOrder.status}_DURING_${reasonPrefix}`,
    error,
  })
  if (isAlreadyTerminalCancellationRace(reconciledOrder.status)) {
    return {
      ...toResult({
        data: {
          canceled: 0,
          reconciled: fills.data?.reconciled ?? 0,
        },
      }),
      reasonCode: error.reasonCode,
      explanation: error.explanation,
      decisionError: error,
    }
  }
  return {
    ...toResult({ errors: [error] }),
    reasonCode: error.reasonCode,
    pauseReason: error.reasonCode,
    explanation: error.explanation,
  }
}
