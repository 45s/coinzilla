import { CanonicalOrder } from "@coinzilla/entities"
import { HARVESTER_EVENT_NAMES } from "../../../../application/events/event-names.js"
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

function createCancellationIntentFailure({ logger, order, reason, state, cause, code, explanation, eventName }) {
  const error = createCancellationBoundaryError({
    code,
    operation: "persist-operational-state-cancellation-intent",
    order,
    reason,
    reasonSuffix: "BUY_CANCEL_INTENT_NOT_DURABLE",
    ...(eventName === undefined ? {} : { eventName }),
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

export async function persistCancellationIntent({
  callback,
  required = true,
  order,
  reason,
  logger,
  state,
}) {
  if (!required) {
    return undefined
  }
  if (typeof callback !== "function") {
    return createCancellationIntentFailure({
      logger,
      order,
      reason,
      state,
      code: CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.OPERATIONAL_STATE_INTENT_NOT_DURABLE,
      explanation: `REASON: Operational State cancellation-intent persistence is unavailable for ${order.market.symbol}; broker cancellation was not attempted.`,
    })
  }
  let intentResult
  try {
    intentResult = await callback({
      order,
      reason,
    })
  } catch (cause) {
    return createCancellationIntentFailure({
      logger,
      order,
      reason,
      state,
      cause,
      eventName: HARVESTER_EVENT_NAMES.ORDER_CANCELLATION_REQUESTED,
      code: CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.OPERATIONAL_STATE_INTENT_PERSISTENCE_FAILED,
      explanation: `REASON: Operational State threw while persisting the cancellation intent for ${order.market.symbol}; broker cancellation was not attempted.`,
    })
  }
  if (intentResult?.ok === true && intentResult.data?.durable === true) {
    return undefined
  }
  return createCancellationIntentFailure({
    logger,
    order,
    reason,
    state,
    cause: intentResult?.errors?.[0],
    eventName: HARVESTER_EVENT_NAMES.ORDER_CANCELLATION_REQUESTED,
    code: CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.OPERATIONAL_STATE_INTENT_NOT_DURABLE,
    explanation: `REASON: Operational State did not acknowledge durable cancellation intent for ${order.market.symbol}; broker cancellation was not attempted.`,
  })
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
    reasonCode: error.reasonCode,
    explanation: error.explanation,
  }
}

export async function persistCancellationOutcome({
  callback,
  required = true,
  order,
  canceledOrder,
  reason,
  outcome,
  logger,
  state,
}) {
  if (!required) {
    return undefined
  }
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

export async function handleCancellationRpcException({
                                                error,
                                                callback,
                                                order,
                                                reason,
                                                logger,
                                                state,
                                                required = true,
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
    required,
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
    reasonCode: brokerError.reasonCode,
    explanation: brokerError.explanation,
  }
}

export async function persistCancellationClassification({
  callback,
  order,
  reason,
  cancelResult,
  logger,
  state,
  required = true,
}) {
  if (callback || required) {
    const classification = classifyCancellationResponse({
      cancelResult,
      order,
    })
    const outcomeFailure = await persistCancellationOutcome({
      callback,
      required,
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

export function createPauseBoundaryNotSentResult(errors) {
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
