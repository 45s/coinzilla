import { CanonicalOrder } from "@coinzilla/entities"
import { HARVESTER_EVENT_NAMES, HARVESTER_EVENT_SOURCE } from "../../../../application/events/event-names.js"
import { mapStrategyPausedData } from "../../../../application/events/lifecycle-event-dtos.js"
import { logOrderLifecycle } from "../../../../application/logging/order-lifecycle-log.js"
import { CONSERVATIVE_DURABLE_INTENT_ERROR_CODES } from "./durable-intent-publication-error.js"
import { createCancellationBoundaryError } from "./owned-buy-cancellation-errors.js"

export function reportCancellationBoundaryFailure({

































  logger,

































  error,
} = {}) {
  if (!error) {
    return
  }
  try {
    logger?.error?.({
      message: error.message,
      component: "ConservativeOrderCancellationWorkflow",
      operation: error.context?.operation ?? "cancel-order",
      eventName: error.context?.eventName ?? null,
      ...error.context,
      code: error.code,
      reasonCode: error.reasonCode ?? null,
      reason: error.explanation ?? `REASON: ${error.message}`,
      error,
      ...(error.cause === undefined ? {} : { cause: error.cause }),
    })
  } catch {
    // Diagnostics must never change the cancellation safety result.
  }
}

async function persistCancellationIntent({







  callback,







  order,







  reason,







  logger,







  state,
}) {
  if (typeof callback !== "function") {
    const error = createCancellationBoundaryError({
      code: CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.OPERATIONAL_STATE_INTENT_NOT_DURABLE,
      operation: "persist-operational-state-cancellation-intent",
      order,
      reason,
      reasonSuffix: "BUY_CANCEL_INTENT_NOT_DURABLE",
      state,
      explanation: `REASON: Operational State cancellation-intent persistence is unavailable for ${order.market.symbol}; broker cancellation was not attempted.`,
    })
    reportCancellationBoundaryFailure({



























      logger,



























      error,
    })
    return createPauseBoundaryNotSentResult(error)
  }
  let intentResult
  try {
    intentResult = await callback({



























      order,



























      reason,
    })
  } catch (cause) {
    const error = createCancellationBoundaryError({
      code: CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.OPERATIONAL_STATE_INTENT_PERSISTENCE_FAILED,
      operation: "persist-operational-state-cancellation-intent",
      order,
      reason,
      reasonSuffix: "BUY_CANCEL_INTENT_NOT_DURABLE",
      eventName: HARVESTER_EVENT_NAMES.ORDER_CANCELLATION_REQUESTED,
      state,
      cause,
      explanation: `REASON: Operational State threw while persisting the cancellation intent for ${order.market.symbol}; broker cancellation was not attempted.`,
    })
    reportCancellationBoundaryFailure({



























      logger,



























      error,
    })
    return createPauseBoundaryNotSentResult(error)
  }
  if (intentResult?.ok !== true || intentResult.data?.durable !== true) {
    const error = createCancellationBoundaryError({
      code: CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.OPERATIONAL_STATE_INTENT_NOT_DURABLE,
      operation: "persist-operational-state-cancellation-intent",
      order,
      reason,
      reasonSuffix: "BUY_CANCEL_INTENT_NOT_DURABLE",
      eventName: HARVESTER_EVENT_NAMES.ORDER_CANCELLATION_REQUESTED,
      state,
      cause: intentResult?.errors?.[0],
      explanation: `REASON: Operational State did not acknowledge durable cancellation intent for ${order.market.symbol}; broker cancellation was not attempted.`,
    })
    reportCancellationBoundaryFailure({



























      logger,



























      error,
    })
    return createPauseBoundaryNotSentResult(error)
  }
  return undefined
}

function createCancellationOutcomeFailure({



  logger,



  order,



  reason,



  state,



  cause,



  code,



  explanation,
}) {
  const error = createCancellationBoundaryError({
    code,
    operation: "persist-operational-state-cancellation-outcome",
    order,
    reason,
    reasonSuffix: "BUY_CANCEL_OUTCOME_NOT_DURABLE",
    state,
    cause,
    explanation,
  })
  reportCancellationBoundaryFailure({






























    logger,






























    error,
  })
  return {

    ok: false,

    cancellationOutcome: "OUTCOME_UNKNOWN",

    errors: [error],
  }
}

async function persistCancellationOutcome({

  callback,

  order,

  canceledOrder,

  reason,

  outcome,

  logger,

  state,
}) {
  if (typeof callback !== "function") {
    return createCancellationOutcomeFailure({
      logger,
      order,
      reason,
      state,
      code: CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.OPERATIONAL_STATE_OUTCOME_NOT_DURABLE,
      explanation: `REASON: Operational State cancellation-outcome persistence is unavailable for ${order.market.symbol}; the broker cancellation outcome cannot be considered durable.`,
    })
  }
  let result
  try {
    result = await callback({





      order,





      canceledOrder,





      reason,





      outcome,
    })
  } catch (cause) {
    return createCancellationOutcomeFailure({
      logger,
      order,
      reason,
      state,
      cause,
      code: CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.OPERATIONAL_STATE_OUTCOME_PERSISTENCE_FAILED,
      explanation: `REASON: Operational State threw while persisting the ${outcome} cancellation outcome for ${order.market.symbol}; the cancellation result remains unknown.`,
    })
  }
  if (result?.ok === true && result.data?.durable === true) {
    return undefined
  }
  return createCancellationOutcomeFailure({
    logger,
    order,
    reason,
    state,
    cause: result?.errors?.[0],
    code: CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.OPERATIONAL_STATE_OUTCOME_NOT_DURABLE,
    explanation: `REASON: Operational State did not acknowledge the ${outcome} cancellation outcome for ${order.market.symbol}; the cancellation result remains unknown.`,
  })
}

function classifyCancellationResponse({






























  cancelResult,






























  order,
}) {
  let outcome
  let canceledOrder
  if (cancelResult?.ok === true && cancelResult.data instanceof CanonicalOrder) {
    canceledOrder = cancelResult.data
    const identityMatches = canceledOrder.clientOrderId === order.clientOrderId &&
      canceledOrder.brokerOrderId === order.brokerOrderId &&
      canceledOrder.market.id === order.market.id &&
      canceledOrder.side === order.side
    if (!identityMatches) {
      outcome = "UNKNOWN"
      canceledOrder = undefined
    } else if (["CANCELED", "FILLED", "REJECTED", "EXPIRED"].includes(canceledOrder.status)) {
      outcome = canceledOrder.status
    } else if (["OPEN", "PARTIALLY_FILLED"].includes(canceledOrder.status)) {
      outcome = "NOT_CANCELED"
    } else {
      outcome = "UNCONFIRMED"
      canceledOrder = undefined
    }
  } else if (cancelResult?.cancellationOutcome === "NOT_SENT") {
    outcome = "NOT_SENT"
  } else if (cancelResult?.cancellationOutcome === "OUTCOME_UNKNOWN") {
    outcome = "OUTCOME_UNKNOWN"
  } else {
    outcome = "UNCONFIRMED"
  }
  return {

























    outcome,

























    canceledOrder,
  }
}

async function handleCancellationRpcException({





  error,





  callback,





  order,





  reason,





  logger,





  state,
}) {
  const brokerError = createCancellationBoundaryError({
    code: CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.BROKER_CANCELLATION_FAILED,
    operation: "cancel-owned-buy-order",
    order,
    reason,
    reasonSuffix: "BUY_CANCELLATION_UNCONFIRMED",
    state,
    cause: error,
    explanation: `REASON: The broker cancellation request failed for ${order.market.symbol}; exchange outcome is unknown and authoritative reconciliation is required.`,
  })
  reportCancellationBoundaryFailure({























    logger,























    error: brokerError,
  })
  const recorded = await persistCancellationOutcome({
    callback,
    order,
    reason,
    outcome: "OUTCOME_UNKNOWN",
    logger,
    state,
  })
  if (recorded?.ok === false) {
    return {


      ...recorded,


      errors: [brokerError, ...(recorded.errors ?? [])],
    }
  }
  return {
    ok: false,
    cancellationOutcome: "OUTCOME_UNKNOWN",
    errors: [brokerError],
  }
}

async function persistCancellationClassification({



  callback,



  order,



  reason,



  cancelResult,



  logger,



  state,
}) {
  if (callback) {
    const classification = classifyCancellationResponse({
























      cancelResult,
























      order,
    })
    const outcomeFailure = await persistCancellationOutcome({
      callback,
      order,
      canceledOrder: classification.canceledOrder,
      reason,
      outcome: classification.outcome,
      logger,
      state,
    })
    if (outcomeFailure) {
      return {
        ...outcomeFailure,
        errors: [
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        ...(Array.isArray(cancelResult?.errors) ? cancelResult.errors : []),
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        ...(outcomeFailure.errors ?? []),
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        ],
      }
    }
    if (["UNKNOWN", "UNCONFIRMED"].includes(classification.outcome)) {
      const error = createCancellationBoundaryError({
        code: CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.BROKER_CANCELLATION_OUTCOME_UNCONFIRMED,
        operation: "classify-broker-cancellation-outcome",
        order,
        reason,
        reasonSuffix: "BUY_CANCELLATION_UNCONFIRMED",
        state,
        cause: cancelResult?.errors?.[0],
        explanation: `REASON: The broker cancellation response did not confirm the owned order identity and terminal state for ${order.market.symbol}; authoritative reconciliation is required.`,
      })
      reportCancellationBoundaryFailure({
























        logger,
























        error,
      })
      return {
        ok: false,
        cancellationOutcome: "OUTCOME_UNKNOWN",
        errors: [error],
      }
    }
  }
  return cancelResult
}

function createPauseBoundaryNotSentResult(errors) {
  const failures = Array.isArray(errors) ? errors : [errors]
  const [error] = failures
  return {
    ok: false,
    cancellationOutcome: "NOT_SENT",
    errors: failures,
    ...(error?.reasonCode === undefined ? {} : {




      pauseReason: error.reasonCode,




      reasonCode: error.reasonCode,
    }),
    ...(error?.explanation === undefined ? {} : { explanation: error.explanation }),
  }
}

function requiresStrategySafetyPauseBoundary({



















  state,



















  symbol,



















  reason,
}) {
  return reason === "STRATEGY_SAFETY_PAUSE" ||
    state.strategySafetyPauseCancellationInProgress.has(symbol) ||
    state.strategySafetyPauseStatuses.get(symbol)?.status === "CANCELLING"
}

function createSafetyPauseBoundaryFailure({
  code,
  operation,
  order,
  reason,
  reasonSuffix,
  eventName,
  state,
  logger,
  cause,
  explanation,
}) {
  const error = createCancellationBoundaryError({
    code,
    operation,
    order,
    reason,
    reasonSuffix,
    eventName,
    state,
    cause,
    explanation,
  })
  reportCancellationBoundaryFailure({






























    logger,






























    error,
  })
  return createPauseBoundaryNotSentResult(error)
}

function mapStrategySafetyPauseEvent({












  state,












  order,












  reason,












  logger,
}) {
  const dataResult = mapStrategyPausedData({
    symbol: order.market.symbol,
    reason: state.strategySafetyPauseStatuses.get(order.market.symbol)?.reason,
  })
  if (dataResult.ok) {
    return dataResult
  }
  return createSafetyPauseBoundaryFailure({
    code: CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.SAFETY_PAUSE_EVENT_INVALID,
    operation: "map-strategy-safety-pause-event",
    order,
    reason,
    reasonSuffix: "BUY_CANCEL_SAFETY_PAUSE_EVENT_NOT_PUBLISHED",
    eventName: HARVESTER_EVENT_NAMES.STRATEGY_PAUSED,
    state,
    logger,
    cause: dataResult.errors?.[0],
    explanation: `REASON: The strategy safety-pause event could not be mapped for ${order.market.symbol}; BUY cancellation was not sent.`,
  })
}

async function publishStrategyPauseEvent({




  eventPublisher,




  data,




  order,




  reason,




  state,




  logger,
}) {
  const { symbol } = order.market
  try {
    const publication = await eventPublisher.publish({
      name: HARVESTER_EVENT_NAMES.STRATEGY_PAUSED,
      source: HARVESTER_EVENT_SOURCE,
      data,
    })
    if (publication?.ok !== true) {
      return createSafetyPauseBoundaryFailure({
        code: CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.SAFETY_PAUSE_EVENT_NOT_ACKNOWLEDGED,
        operation: "publish-strategy-safety-pause-event",
        order,
        reason,
        reasonSuffix: "BUY_CANCEL_SAFETY_PAUSE_EVENT_NOT_PUBLISHED",
        eventName: HARVESTER_EVENT_NAMES.STRATEGY_PAUSED,
        state,
        logger,
        cause: publication?.errors?.[0],
        explanation: `REASON: The strategy safety-pause event was not acknowledged for ${symbol}; BUY cancellation was not sent.`,
      })
    }
    const status = state.strategySafetyPauseStatuses.get(symbol)
    state.strategySafetyPauseStatuses.set(symbol, Object.freeze({















      ...status,















      pauseEventPublished: true,
    }))
    return undefined
  } catch (cause) {
    return createSafetyPauseBoundaryFailure({
      code: CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.SAFETY_PAUSE_EVENT_PUBLICATION_FAILED,
      operation: "publish-strategy-safety-pause-event",
      order,
      reason,
      reasonSuffix: "BUY_CANCEL_SAFETY_PAUSE_EVENT_NOT_PUBLISHED",
      eventName: HARVESTER_EVENT_NAMES.STRATEGY_PAUSED,
      state,
      logger,
      cause,
      explanation: `REASON: The strategy safety-pause event publisher threw for ${symbol}; BUY cancellation was not sent.`,
    })
  }
}

async function publishStrategySafetyPauseEvent({






  state,






  eventPublisher,






  order,






  reason,






  logger,
}) {
  const { symbol } = order.market
  if (typeof eventPublisher?.publish !== "function") {
    return createSafetyPauseBoundaryFailure({
      code: CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.SAFETY_PAUSE_EVENT_PUBLISHER_UNAVAILABLE,
      operation: "publish-strategy-safety-pause-event",
      order,
      reason,
      reasonSuffix: "BUY_CANCEL_SAFETY_PAUSE_EVENT_NOT_PUBLISHED",
      eventName: HARVESTER_EVENT_NAMES.STRATEGY_PAUSED,
      state,
      logger,
      explanation: `REASON: The strategy safety-pause event publisher is unavailable for ${symbol}; BUY cancellation was not sent.`,
    })
  }
  const dataResult = mapStrategySafetyPauseEvent({









    state,









    order,









    reason,









    logger,
  })
  if (dataResult?.ok === false) {
    return dataResult
  }
  return publishStrategyPauseEvent({
    eventPublisher,
    data: dataResult.data,
    order,
    reason,
    state,
    logger,
  })
}

async function ensureStrategySafetyPauseAtBrokerBoundary({






  state,






  eventPublisher,






  order,






  reason,






  logger,
}) {
  const { symbol } = order.market
  const status = state.strategySafetyPauseStatuses.get(symbol)
  // Explicit safety-pause cancellations and durable CANCELLING status both
  // require the pause boundary, even if the in-memory marker has unwound.
  if (!requiresStrategySafetyPauseBoundary({
















    state,
















    symbol,
















    reason,
  })) {
    return undefined
  }
  state.paused.add(symbol)
  state.durablePausedMarkets.add(symbol)
  if (status?.pauseFactPersisted !== true) {
    return createSafetyPauseBoundaryFailure({
      code: CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.SAFETY_PAUSE_FACT_NOT_DURABLE,
      operation: "verify-strategy-safety-pause-fact",
      order,
      reason,
      reasonSuffix: "BUY_CANCEL_SAFETY_PAUSE_NOT_DURABLE",
      eventName: HARVESTER_EVENT_NAMES.STRATEGY_PAUSED,
      state,
      logger,
      explanation: `REASON: The durable strategy safety-pause fact is not committed for ${symbol}; BUY cancellation was not sent.`,
    })
  }
  if (status.pauseEventPublished === true) {
    return undefined
  }
  return publishStrategySafetyPauseEvent({




    state,




    eventPublisher,




    order,




    reason,




    logger,
  })
}

async function executeBrokerCancellation({




  broker,




  callback,




  order,




  reason,




  logger,




  state,
}) {
  logOrderLifecycle({
    logger,
    order,
    ownership: state?.registry?.getOwnership?.({ clientOrderId: order.clientOrderId }),
    status: "CANCEL_REQUESTED",
  })
  try {
    const cancelResult = await broker.cancelOrder({ order })
    return persistCancellationClassification({
      callback,
      order,
      reason,
      cancelResult,
      logger,
      state,
    })
  } catch (error) {
    return handleCancellationRpcException({
      error,
      callback,
      order,
      reason,
      logger,
      state,
    })
  }
}

async function cancelOrderWithOperationalStateTransition({

















  dependencies,

















  order,

















  reason,
}) {
  const {
    broker,
    onOperationalStateCancellationIntent,
    onOperationalStateCancellationOutcome,
    logger,
    state,
  } = dependencies
  const intentFailure = await persistCancellationIntent({
    callback: onOperationalStateCancellationIntent,
    order,
    reason,
    logger,
    state,
  })
  if (intentFailure) {
    return intentFailure
  }
  const pauseGate = await ensureStrategySafetyPauseAtBrokerBoundary({
    state,
    eventPublisher: dependencies.eventPublisher,
    order,
    reason,
    logger,
  })
  if (pauseGate) {
    const recordedOutcome = await persistCancellationOutcome({
      callback: onOperationalStateCancellationOutcome,
      order,
      reason,
      outcome: "NOT_SENT",
      logger,
      state,
    })
    if (recordedOutcome?.ok === false) {
      return {
        ...recordedOutcome,
        errors: [
                                ...(pauseGate.errors ?? []),
                                ...(recordedOutcome.errors ?? []),
                                ],
      }
    }
    return pauseGate
  }
  return executeBrokerCancellation({
    broker,
    callback: onOperationalStateCancellationOutcome,
    order,
    reason,
    logger,
    state,
  })
}


export function createConservativeOrderCancellationCommand({






























  dependencies,






























  state,
} = {}) {
  const {
    broker,
    eventPublisher,
    onOperationalStateCancellationIntent,
    onOperationalStateCancellationOutcome,
    logger,
  } = dependencies
  return (options = {}) => cancelOrderWithOperationalStateTransition({
    dependencies: {
      broker,
      eventPublisher,
      onOperationalStateCancellationIntent,
      onOperationalStateCancellationOutcome,
      logger,
      state,
    },
    ...options,
  })
}
