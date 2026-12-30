/**
 * Durable submission intent, LPR sell reservation and unresolved-outcome callbacks.
 */
import { LEGACY_POSITION_REDUCER_TRANSITION_ERROR_CODES, LegacyPositionReducerTransitionError } from "../domain/transition-error.js"

export function traceLprOrder({ logger, stage, ...details } = {}) {
  const explanation = details.explanation ??
    (typeof details.reason === "string" && details.reason.startsWith("REASON: ")
      ? details.reason
      : undefined)
  logger?.warn?.({
    ...details,
    ...(explanation ? {
      reason: explanation,
      explanation,
    } : {}),
    message: `LPR_ORDER_TRACE reservation.${stage}`,
  })
}

function traceUnresolvedSubmissionRequest({
    logger,
    input,
  }) {
  traceLprOrder({
    logger,
    stage: "unresolved_stop.request",
    symbol: input.symbol ?? input.order?.market?.symbol,
    order: input.order,
    outcome: input.outcome ?? "UNKNOWN",
    reason: input.explanation ?? input.reason ?? null,
    explanation: input.explanation ??
      `REASON: LPR submission outcome is unresolved because ${input.reason ?? input.outcome ?? "the broker outcome could not be confirmed"}; the original order identity remains reserved.`,
  })
}

async function persistUnresolvedSubmission({ onUnresolvedSubmission, input, logger }) {
  try {
    return await onUnresolvedSubmission(input)
  } catch (error) {
    traceLprOrder({
      logger,
      stage: "unresolved_stop.error",
      symbol: input.symbol ?? input.order?.market?.symbol,
      order: input.order,
      error: {
        name: error?.name,
        code: error?.code,
      },
    })
    throw error
  }
}

function assertDurableUnresolvedSubmission({
    result,
    input,
  }) {
  if (result?.ok === true && result.data?.durable === true) {
    return
  }
  throw result?.errors?.[0] ??
    new LegacyPositionReducerTransitionError({
      message: "Legacy Position Reducer unresolved submission STOP was not durably acknowledged",
      code: LEGACY_POSITION_REDUCER_TRANSITION_ERROR_CODES.SELL_SUBMISSION_STOP_ACK_NOT_DURABLE,
      symbol: input.symbol ?? input.order?.market?.symbol,
      stage: "RS_SELL_SUBMISSION_UNRESOLVED_STOP",
      operation: "onUnresolvedSubmission",
      context: { clientOrderId: input.order?.clientOrderId },
    })
}

async function handleUnresolvedSubmission({ onUnresolvedSubmission, logger, input }) {
  traceUnresolvedSubmissionRequest({
    logger,
    input,
  })
  const result = await persistUnresolvedSubmission({
    onUnresolvedSubmission,
    input,
    logger,
  })
  traceLprOrder({
    logger,
    stage: "unresolved_stop.result",
    symbol: input.symbol ?? input.order?.market?.symbol,
    order: input.order,
    ok: result?.ok === true,
    durable: result?.data?.durable === true,
    errorCodes: result?.errors?.map((error) => error?.code ?? error?.name) ?? [],
  })
  assertDurableUnresolvedSubmission({
    result,
    input,
  })
}

export function createUnresolvedSubmissionCallback({ onUnresolvedSubmission, logger } = {}) {
  return (input = {}) => handleUnresolvedSubmission({
    onUnresolvedSubmission,
    logger,
    input,
  })
}

function assertDurableSubmissionIntent({ input, result }) {
  if (result?.ok === true && result.data?.durable === true) {
    return
  }
  throw result?.errors?.[0] ??
    new LegacyPositionReducerTransitionError({
      message: "Legacy Position Reducer SELL intent was not durably acknowledged before cycle reservation",
      code: LEGACY_POSITION_REDUCER_TRANSITION_ERROR_CODES.SELL_SUBMISSION_INTENT_NOT_DURABLE,
      symbol: input.symbol ?? input.order?.market?.symbol,
      stage: "RS_SELL_SUBMISSION_INTENT",
      operation: "onDurableSubmissionIntent",
      context: { clientOrderId: input.order?.clientOrderId },
    })
}

async function persistDurableSubmissionIntent({ input, onDurableSubmissionIntent, logger }) {
  traceLprOrder({
    logger,
    stage: "intent.request",
    symbol: input.symbol,
    order: input.order,
  })
  let result
  try {
    result = await onDurableSubmissionIntent(input)
  } catch (error) {
    traceLprOrder({
      logger,
      stage: "intent.error",
      symbol: input.symbol,
      order: input.order,
      error: {
        name: error?.name,
        code: error?.code,
      },
    })
    throw error
  }
  traceLprOrder({
    logger,
    stage: "intent.result",
    symbol: input.symbol,
    order: input.order,
    durable: result?.data?.durable === true,
    ok: result?.ok === true,
  })
  assertDurableSubmissionIntent({
    input,
    result,
  })
  return result
}

export function createDurableSubmissionIntentCallbacks({ onDurableSubmissionIntent, logger } = {}) {
  const precommittedByClientOrderId = new Map()
  return Object.freeze({
    persistBeforeSellReservation: async (input = {}) => {
      const result = await persistDurableSubmissionIntent({
        input,
        onDurableSubmissionIntent,
        logger,
      })
      precommittedByClientOrderId.set(input.order.clientOrderId, result)
      return result
    },
    onDurableSubmissionIntent: async (input = {}) => {
      const clientOrderId = input.order?.clientOrderId
      if (!precommittedByClientOrderId.has(clientOrderId)) {
        return onDurableSubmissionIntent(input)
      }
      const result = precommittedByClientOrderId.get(clientOrderId)
      precommittedByClientOrderId.delete(clientOrderId)
      return result
    },
  })
}

function assertLegacyPositionReducerSellPlan(input) {
  if (!input.sellPlan || typeof input.sellPlan !== "object" || Array.isArray(input.sellPlan)) {
    throw new LegacyPositionReducerTransitionError({
      message: "Legacy Position Reducer SELL submission requires its original mixed-SELL allocation plan",
      code: LEGACY_POSITION_REDUCER_TRANSITION_ERROR_CODES.SELL_ALLOCATION_PLAN_INVALID,
      symbol: input.symbol ?? input.order?.market?.symbol,
      stage: "LPR_SELL_CYCLE_RESERVATION",
      operation: "assertLegacyPositionReducerSellPlan",
      context: Object.fromEntries([
        ["clientOrderId", input.order?.clientOrderId],
        ["positionId", input.ownership?.positionId],
        ["cycleId", input.ownership?.cycleId],
      ].filter(([, value]) => value !== undefined)),
    })
  }
}

function assertDurableLegacyPositionReducerSellReservation({ reserved, input }) {
  if (reserved?.ok === true && reserved.data?.durable === true) {
    return
  }
  throw reserved?.errors?.[0] ??
    new LegacyPositionReducerTransitionError({
      message: "Legacy Position Reducer sole-SELL cycle reservation was not durably acknowledged",
      code: LEGACY_POSITION_REDUCER_TRANSITION_ERROR_CODES.SELL_SUBMISSION_RESERVATION_NOT_DURABLE,
      symbol: input.symbol ?? input.order?.market?.symbol,
      stage: "RS_SELL_CYCLE_RESERVATION",
      operation: "onSellReserved",
      context: {
        clientOrderId: input.order?.clientOrderId,
        positionId: input.ownership?.positionId,
        cycleId: input.ownership?.cycleId,
      },
    })
}

async function reserveLegacyPositionReducerPendingOrder({
  input,
  onSellReserved,
  persistBeforeSellReservation,
  logger,
}) {
  assertLegacyPositionReducerSellPlan(input)
  await persistBeforeSellReservation({
    ...input,
    purpose: input.purpose ?? input.ownership?.purpose ?? null,
  })
  traceLprOrder({
    logger,
    stage: "cycle_reservation.request",
    symbol: input.symbol,
    order: input.order,
    ownership: input.ownership,
    sellPlan: input.sellPlan,
  })
  let reserved
  try {
    reserved = await onSellReserved({
      order: input.order,
      ownership: input.ownership,
      sellPlan: input.sellPlan,
      durableIntent: true,
    })
  } catch (error) {
    traceLprOrder({
      logger,
      stage: "cycle_reservation.error",
      symbol: input.symbol,
      order: input.order,
      ownership: input.ownership,
      error: {
        name: error?.name,
        code: error?.code,
      },
    })
    throw error
  }
  traceLprOrder({
    logger,
    stage: "cycle_reservation.result",
    symbol: input.symbol,
    order: input.order,
    ownership: input.ownership,
    durable: reserved?.data?.durable === true,
    ok: reserved?.ok === true,
  })
  assertDurableLegacyPositionReducerSellReservation({
    reserved,
    input,
  })
}

function resolveReservationFailureReason({
  durableIntentAttempted,
  durableIntentCommitted,
  error,
} = {}) {
  if (!durableIntentAttempted || durableIntentCommitted) {
    return "SELL_SUBMISSION_REQUIRES_RECONCILIATION"
  }
  return error?.failureClass === "VALIDATION"
    ? "SELL_INTENT_VALIDATION_FAILED"
    : "SELL_INTENT_PERSISTENCE_FAILED"
}

function traceLprReservationFailure({
  logger,
  input,
  durableIntentAttempted,
  durableIntentCommitted,
  registrationAttempted,
  error,
}) {
  traceLprOrder({
    logger,
    stage: "failed",
    symbol: input.symbol ?? input.order?.market?.symbol,
    order: input.order,
    durableIntentAttempted,
    durableIntentCommitted,
    registrationAttempted,
    reason: resolveReservationFailureReason({
      durableIntentAttempted,
      durableIntentCommitted,
      error,
    }),
    error: {
      name: error?.name,
      code: error?.code,
    },
  })
}

export function createPendingOrderCallback({
  executionCallbacks,
  onSellReserved,
  persistBeforeSellReservation,
  latchUnresolvedSubmission,
  logger,
} = {}) {
  return async (input = {}) => {
    if (input.order?.side !== "SELL") {
      return executionCallbacks.onPendingOrder(input)
    }
    let registrationAttempted = false
    let durableIntentAttempted = false
    let durableIntentCommitted = false
    const persistIntentBeforeReservation = async (reservationInput) => {
      durableIntentAttempted = true
      const result = await persistBeforeSellReservation(reservationInput)
      durableIntentCommitted = true
      return result
    }
    try {
      await reserveLegacyPositionReducerPendingOrder({
        input,
        onSellReserved,
        persistBeforeSellReservation: persistIntentBeforeReservation,
        logger,
      })
      registrationAttempted = true
      return await executionCallbacks.onPendingOrder(input)
    } catch (error) {
      traceLprReservationFailure({
        logger,
        input,
        durableIntentAttempted,
        durableIntentCommitted,
        registrationAttempted,
        error,
      })
      if (durableIntentAttempted || registrationAttempted) {
        await latchUnresolvedSubmission({
          ...input,
          outcome: "UNKNOWN",
          reason: resolveReservationFailureReason({
            durableIntentAttempted,
            durableIntentCommitted,
            error,
          }),
          error,
        })
      }
      throw error
    }
  }
}

function createKnownNotSentSubmissionError({ order, reason } = {}) {
  return new LegacyPositionReducerTransitionError({
    code: LEGACY_POSITION_REDUCER_TRANSITION_ERROR_CODES.SUBMISSION_DEFERRED_BEFORE_BROKER,
    message: "The registered order was deferred before broker placement; no broker request was attempted.",
    operation: "deferRegisteredOrderBeforeBrokerPlacement",
    context: Object.fromEntries([
      ["clientOrderId", order?.clientOrderId],
      ["reason", reason],
    ].filter(([, value]) => value !== undefined)),
  })
}

function assertKnownNotSentSubmissionCleanup({ callbackResult, order } = {}) {
  const cleanup = callbackResult?.data ?? callbackResult
  if (cleanup?.removed === true &&
      (order?.side !== "SELL" || cleanup?.released === true)) {
    return
  }
  throw new LegacyPositionReducerTransitionError({
    code: LEGACY_POSITION_REDUCER_TRANSITION_ERROR_CODES.SUBMISSION_DEFERRED_CLEANUP_NOT_CONFIRMED,
    message: "The known-not-sent order deferral did not confirm pending-order removal and SELL reservation release.",
    operation: "cleanupRegisteredOrderDeferredBeforeBrokerPlacement",
    context: {
      clientOrderId: order?.clientOrderId,
      side: order?.side,
    },
  })
}

async function notifySubmissionDeferred({ executionCallbacks, latchUnresolvedSubmission, input } = {}) {
  let callbackError
  let callbackResult
  try {
    callbackResult = await executionCallbacks.onSubmissionDeferred(input)
  } catch (error) {
    callbackError = error
  }
  if (input.order?.side === "SELL" && input.registered === true) {
    await latchUnresolvedSubmission({
      ...input,
      outcome: "UNKNOWN",
      reason: input.reason ?? "SOLE_SELL_SUBMISSION_DEFERRED",
    })
  }
  if (callbackError) {
    throw callbackError
  }
  return callbackResult
}

async function latchFailedKnownNotSentCleanup({ latchUnresolvedSubmission, input, error } = {}) {
  try {
    await latchUnresolvedSubmission({
      ...input,
      outcome: "UNKNOWN",
      reason: "SUBMISSION_DEFERRED_CLEANUP_FAILED",
      error,
    })
  } catch (stopError) {
    throw new AggregateError(
      [error, stopError],
      "Known-not-sent submission cleanup failed and the unresolved STOP could not be durably acknowledged",
      { cause: stopError },
    )
  }
}

async function cleanupKnownNotSentSubmission({ executionCallbacks, latchUnresolvedSubmission, input } = {}) {
  const notSentError = createKnownNotSentSubmissionError(input)
  try {
    const callbackResult = await executionCallbacks.onSubmissionFailure({
      order: input.order,
      outcome: "REJECTED",
      errors: [notSentError],
    })
    assertKnownNotSentSubmissionCleanup({
      callbackResult,
      order: input.order,
    })
    return callbackResult
  } catch (error) {
    await latchFailedKnownNotSentCleanup({
      latchUnresolvedSubmission,
      input,
      error,
    })
    throw error
  }
}

export function createSubmissionDeferredCallback({
  executionCallbacks,
  latchUnresolvedSubmission,
} = {}) {
  return async (input = {}) => {
    if (input.registered === true && input.brokerRequestAttempted === false) {
      return cleanupKnownNotSentSubmission({
        executionCallbacks,
        latchUnresolvedSubmission,
        input,
      })
    }
    return notifySubmissionDeferred({
      executionCallbacks,
      latchUnresolvedSubmission,
      input,
    })
  }
}

function isRecoverableLprSellFilterRejection({
  outcome,
  order,
  errors,
} = {}) {
  const [submissionError] = errors ?? []
  return outcome === "REJECTED" &&
    order?.side === "SELL" &&
    errors?.length === 1 &&
    [
      "DEFINITE_EXCHANGE_FILTER_REJECTED",
      LEGACY_POSITION_REDUCER_TRANSITION_ERROR_CODES.SUBMISSION_DEFERRED_BEFORE_BROKER,
    ].includes(submissionError?.code) &&
    submissionError?.outcomeUnknown !== true
}

function hasConfirmedLprSellRejectionCleanup({ outcome, input, callbackResult } = {}) {
  const cleanup = callbackResult?.data ?? callbackResult
  return isRecoverableLprSellFilterRejection(input) &&
    outcome === "REJECTED" &&
    cleanup?.removed === true &&
    cleanup?.released === true
}

export function createSubmissionFailureCallback({
  executionCallbacks,
  onUnresolvedSubmission,
  logger,
} = {}) {
  const latchUnresolvedSubmission = createUnresolvedSubmissionCallback({
    onUnresolvedSubmission,
    logger,
  })
  return async (input = {}) => {
    let callbackError
    let callbackResult
    try {
      callbackResult = await executionCallbacks.onSubmissionFailure(input)
    } catch (error) {
      callbackError = error
    }
    const definiteLprSellFilterRejection = isRecoverableLprSellFilterRejection(input)
    const recoverableLprSellRejection = hasConfirmedLprSellRejectionCleanup({
      outcome: input.outcome,
      input,
      callbackResult,
    })
    const cleanupError = definiteLprSellFilterRejection && !recoverableLprSellRejection
      ? callbackError ?? new LegacyPositionReducerTransitionError({
          message: "Definite Legacy Position Reducer SELL rejection cleanup was not durably confirmed",
          code: LEGACY_POSITION_REDUCER_TRANSITION_ERROR_CODES.SELL_REJECTION_CLEANUP_NOT_DURABLE,
          symbol: input.order?.market?.symbol,
          stage: "LPR_SELL_REJECTION_CLEANUP",
          operation: "onSubmissionFailure",
          context: { clientOrderId: input.order?.clientOrderId },
        })
      : callbackError
    if (!recoverableLprSellRejection || cleanupError) {
      await latchUnresolvedSubmission({
        ...input,
        ...(cleanupError
          ? {
              reason: "SUBMISSION_FAILURE_CLEANUP_FAILED",
              error: cleanupError,
            }
          : {}),
      })
    }
    if (cleanupError) {
      throw cleanupError
    }
    return callbackResult
  }
}
