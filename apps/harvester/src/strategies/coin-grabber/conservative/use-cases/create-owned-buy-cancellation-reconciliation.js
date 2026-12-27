import { CanonicalOrder } from "@coinzilla/entities"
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
import { createOwnedBuyReconciliationError } from "./owned-buy-cancellation-errors.js"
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

function isNotSentCancellationResult(result) {
  return result?.cancellationOutcome === "NOT_SENT" ||
    result?.outcome === "NOT_SENT" ||
    result?.data?.outcome === "NOT_SENT"
}

function matchesOwnedBuyCancellationIdentity({





























  cancellation,





























  order,
}) {
  return cancellation.clientOrderId === order.clientOrderId &&
    cancellation.brokerOrderId === order.brokerOrderId &&
    cancellation.market.id === order.market.id &&
    cancellation.side === "BUY"
}

function isTerminalOwnedBuyCancellation(cancellation) {
  return ["CANCELED", "FILLED", "REJECTED", "EXPIRED"].includes(cancellation.status)
}

function createOwnedBuyCancellationFailureError({
  error,
  order,
  reasonCode,
  explanation,
  operation = "validate-broker-cancellation-response",
}) {
  if (error instanceof ConservativeDurableIntentPublicationError) {
    return error
  }
  return createOwnedBuyReconciliationError({
    code: reasonCode.endsWith("_NOT_SENT")
    ? CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.BROKER_CANCELLATION_NOT_SENT
    : CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.BROKER_CANCELLATION_OUTCOME_UNCONFIRMED,
    operation,
    order,
    reasonCode,
    explanation,
    cause: error,
  })
}

function resolveCancellationFailureDetails({





  error,





  result,





  reasonPrefix,





  reasonSuffix,





  order,
}) {
  const reasonCode = error?.reasonCode ?? result?.reasonCode ??
    `${reasonPrefix}_BUY_CANCELLATION_${reasonSuffix}`
  const explanation = error?.explanation ?? result?.explanation ?? (
    reasonSuffix === "NOT_SENT"
      ? `REASON: The broker confirmed that BUY cancellation for ${order.market.symbol} was not sent; the owned order remains active and requires a safe retry after the blocking condition is resolved.`
      : `REASON: BUY cancellation for ${order.market.symbol} was blocked because ${reasonCode}.`
  )
  return {
























    reasonCode,
























    explanation,
  }
}

function createCancellationFailureStateUpdateError({










  context,










  order,










  reasonPrefix,










  cause,
} = {}) {
  return createOwnedBuyReconciliationError({
    code: CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.CANCELLATION_FAILURE_STATE_UPDATE_FAILED,
    operation: "record-owned-buy-cancellation-failure-state",
    order,
    reasonCode: `${reasonPrefix}_BUY_CANCELLATION_FAILURE_STATE_UPDATE_FAILED`,
    explanation: `REASON: The strategy could not persist the failed/unknown BUY cancellation state during ${reasonPrefix}; the broker outcome remains unresolved.`,
    cause,
    state: context.state,
  })
}

function createCancellationFailureStateResult({





  context,





  order,





  reasonPrefix,





  typedError,





  cause,
}) {
  const stateError = createCancellationFailureStateUpdateError({







    context,







    order,







    reasonPrefix,







    cause,
  })
  return {
    ok: false,
    errors: [stateError, typedError],
    pauseReason: stateError.reasonCode,
    reasonCode: stateError.reasonCode,
    explanation: stateError.explanation,
  }
}

async function invokeCancellationFailureHandler({
  handler,
  context,
  order,
  reasonCode,
  explanation,
  typedError,
  result,
  pauseOnFailure,
  reasonPrefix,
}) {
  try {
    const failure = await handler({
      symbol: order.market.symbol,
      order,
      reason: reasonCode,
      reasonCode,
      explanation,
      error: typedError,
      cancellationResultOk: result?.ok,
      cancellationOutcome: result?.cancellationOutcome ?? result?.outcome ?? result?.data?.outcome,
      pauseOnFailure,
    })
    return {
      ...failure,
      errors: [typedError],
      pauseReason: reasonCode,
      reasonCode,
      explanation,
    }
  } catch (cause) {
    return createCancellationFailureStateResult({
      context,
      order,
      reasonPrefix,
      typedError,
      cause,
    })
  }
}

async function markOwnedBuyCancellationFailure({
  context,
  order,
  reasonPrefix,
  reasonSuffix,
  error,
  pauseOnFailure,
  unknown = false,
  result,
}) {
  const { reasonCode, explanation } = resolveCancellationFailureDetails({


    error,


    result,


    reasonPrefix,


    reasonSuffix,


    order,
  })
  const typedError = createOwnedBuyCancellationFailureError({







    error,







    order,







    reasonCode,







    explanation,
  })
  const handler = unknown ? context.markCancellationUnknown : context.markCancellationFailure
  if (typeof handler !== "function") {
    return createCancellationFailureStateResult({



      context,



      order,



      reasonPrefix,



      typedError,
    })
  }
  return invokeCancellationFailureHandler({
    handler,
    context,
    order,
    reasonCode,
    explanation,
    typedError,
    result,
    pauseOnFailure,
    reasonPrefix,
  })
}

function createUnconfirmedCancellationResponseError({
















  order,
















  reasonPrefix,
















  result,
} = {}) {
  return result?.errors?.[0] ?? createOwnedBuyReconciliationError({
    code: CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.BROKER_CANCELLATION_OUTCOME_UNCONFIRMED,
    operation: "validate-broker-cancellation-response",
    order,
    reasonCode: `${reasonPrefix}_BUY_CANCELLATION_UNCONFIRMED`,
    explanation: `REASON: Broker did not confirm a canonical BUY cancellation during ${reasonPrefix}; the exchange outcome must be reconciled before shutdown can proceed.`,
  })
}

function markCancellationResponseFailure({
  context,
  order,
  reasonPrefix,
  pauseOnFailure,
  error,
  reasonSuffix,
  unknown,
  result,
}) {
  return markOwnedBuyCancellationFailure({
    context,
    order,
    reasonPrefix,
    reasonSuffix,
    error,
    pauseOnFailure,
    unknown,
    result,
  })
}

function resolveCancellationResponseFailure({
















  order,
















  result,
















  reasonPrefix,
}) {
  if (!result?.ok || !(result.data instanceof CanonicalOrder)) {
    return {
      reasonSuffix: isNotSentCancellationResult(result) ? "NOT_SENT" : "UNCONFIRMED",
      error: createUnconfirmedCancellationResponseError({








        order,








        reasonPrefix,








        result,
      }),
      unknown: false,
    }
  }
  const cancellation = result.data
  if (!matchesOwnedBuyCancellationIdentity({


























    cancellation,


























    order,
  })) {
    return {
      reasonSuffix: "IDENTITY_MISMATCH",
      error: createOwnedBuyReconciliationError({
        code: CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.BROKER_CANCELLATION_OUTCOME_UNCONFIRMED,
        operation: "validate-broker-cancellation-identity",
        order,
        reasonCode: `${reasonPrefix}_BUY_CANCELLATION_IDENTITY_MISMATCH`,
        explanation: `REASON: BUY cancellation response does not match the owned order during ${reasonPrefix}; the broker outcome remains unknown.`,
      }),
      unknown: true,
    }
  }
  if (!isTerminalOwnedBuyCancellation(cancellation)) {
    return {
      reasonSuffix: "UNCONFIRMED",
      error: createOwnedBuyReconciliationError({
        code: CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.BROKER_CANCELLATION_OUTCOME_UNCONFIRMED,
        operation: "validate-broker-cancellation-terminal-state",
        order,
        reasonCode: `${reasonPrefix}_BUY_CANCELLATION_UNCONFIRMED`,
        explanation: `REASON: BUY cancellation did not return a terminal order state during ${reasonPrefix}; authoritative broker reconciliation is required.`,
      }),
      unknown: true,
    }
  }
  return null
}

export async function validateOwnedBuyCancellationResponse({




  context,




  order,




  result,




  reasonPrefix,




  pauseOnFailure,
}) {
  const failure = resolveCancellationResponseFailure({













    order,













    result,













    reasonPrefix,
  })
  if (failure) {
    return markCancellationResponseFailure({
      context,
      order,
      reasonPrefix,
      pauseOnFailure,
      result,
      ...failure,
    })
  }
  return {






















    ok: true,






















    data: result.data,
  }
}

function createRegistryReconciliationError({
  order,
  reasonPrefix,
  operation,
  reasonSuffix,
  explanation,
  cause,
  state,
} = {}) {
  return createOwnedBuyReconciliationError({
    code: CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.REGISTRY_RECONCILIATION_FAILED,
    operation,
    order,
    reasonCode: `${reasonPrefix}_${reasonSuffix}`,
    explanation,
    cause,
    state,
  })
}

function resolveCurrentRegistryOrder({































  registry,































  order,
}) {
  return registry.getOrder({
    clientOrderId: order.clientOrderId,
  })
}

function createCancellationRegistryFailure({
  context,
  order,
  reasonPrefix,
  operation,
  reasonSuffix,
  explanation,
  cause,
}) {
  return {
    ok: false,
    error: createRegistryReconciliationError({
      order,
      reasonPrefix,
      operation,
      reasonSuffix,
      explanation,
      cause,
      state: context.state,
    }),
  }
}

function applyCancellationRegistryUpdate({








  context,








  order,








  cancellation,








  reasonPrefix,
}) {
  try {
    const currentOrder = resolveCurrentRegistryOrder({













      registry: context.state.registry,













      order,
    })
    if (currentOrder?.status === "FILLED" && cancellation.status === "CANCELED") {
      return {





        ok: true,





        data: { reconciledOrder: currentOrder },
      }
    }
    const update = context.state.registry.applyUpdate({ order: cancellation })
    if (update.unknown) {
      return createCancellationRegistryFailure({
        context, order, reasonPrefix,
        operation: "verify-cancellation-order-ownership",
        reasonSuffix: "BUY_CANCELLATION_NOT_REGISTERED",
        explanation: "REASON: BUY cancellation response is not registered as a Harvester-owned order; no unowned order state may be adopted.",
      })
    }
    context.state.registry = update.registry
    const reconciledOrder = resolveCurrentRegistryOrder({













      registry: context.state.registry,













      order,
    })
    if (update.stale && !["CANCELED", "FILLED", "REJECTED", "EXPIRED"].includes(reconciledOrder?.status)) {
      return createCancellationRegistryFailure({
        context, order, reasonPrefix,
        operation: "verify-cancellation-registry-transition",
        reasonSuffix: "BUY_CANCELLATION_UNCONFIRMED",
        explanation: "REASON: BUY cancellation response is stale and the owned order remains open; authoritative reconciliation is required.",
      })
    }
    return {















      ok: true,















      data: { reconciledOrder },
    }
  } catch (cause) {
    return createCancellationRegistryFailure({
      context, order, reasonPrefix,
      operation: "apply-broker-cancellation-to-order-registry",
      reasonSuffix: "BUY_CANCELLATION_RECONCILIATION_FAILED",
      explanation: `REASON: The order registry failed while applying or verifying the broker cancellation during ${reasonPrefix}; the cancellation remains unconfirmed.`,
      cause,
    })
  }
}

export async function applyOwnedBuyCancellationToRegistry({



  context,



  order,



  cancellation,



  reasonPrefix,



  pauseOnFailure,
}) {
  const result = applyCancellationRegistryUpdate({





    context,





    order,





    cancellation,





    reasonPrefix,
  })
  if (result.ok) {
    return result
  }
  return context.markCancellationUnknown({
    symbol: order.market.symbol,
    order,
    reason: result.error.reasonCode,
    reasonCode: result.error.reasonCode,
    explanation: result.error.explanation,
    error: result.error,
    pauseOnFailure,
  })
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
