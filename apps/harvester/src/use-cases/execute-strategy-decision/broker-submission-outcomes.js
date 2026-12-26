import { StrategyDecisionExecutionError, STRATEGY_DECISION_EXECUTION_ERROR_CODES } from "../errors/strategy-decision-execution-error.js"
import { toResult } from "@coinzilla/utils"
import { getOwnershipMetadata, attachAcknowledgedOrderProviderIdentity } from "./execution-context.js"
import { persistDurableSubmissionOutcome } from "./submission-outcome.js"


function getBrokerSubmissionErrors({ brokerResult } = {}) {
  return brokerResult?.errors ?? [
    brokerResult?.error ?? new TypeError(
      "Broker did not return an acknowledged canonical order",
    ),
  ]
}


function isSingleDefinitiveBrokerError({ errors } = {}) {
  return errors.length === 1 && errors[0]?.outcomeUnknown !== true
}


function isDefiniteBrokerRejection({
  pendingOrder,
  errors,
} = {}) {
  if (!isSingleDefinitiveBrokerError({ errors })) {
    return false
  }
  const [error] = errors
  return (
    error?.code === "DEFINITE_EXCHANGE_FILTER_REJECTED" ||
    (
      pendingOrder.type === "LIMIT_MAKER" &&
      error?.code === "POST_ONLY_WOULD_TAKE"
    )
  )
}


function classifyBrokerSubmissionOutcome({
  brokerResult,
  errors,
  pendingOrder,
} = {}) {
  if (isDefiniteBrokerRejection({
    pendingOrder,
    errors,
  })) {
    return "REJECTED"
  }
  if (brokerResult?.thrown === true || brokerResult?.ok === true) {
    return "UNKNOWN"
  }
  return "REJECTED_OR_UNKNOWN"
}


export function classifyBrokerSubmissionFailure({
  pendingOrder,
  brokerResult,
} = {}) {
  const errors = getBrokerSubmissionErrors({ brokerResult })
  return {
    errors,
    outcome: classifyBrokerSubmissionOutcome({
      brokerResult,
      errors,
      pendingOrder,
    }),
  }
}


export async function handleBrokerPlacementException({ context, candidate, error } = {}) {
  return handleBrokerFailureResult({
    context,
    candidate,
    brokerResult: {
      ok: false,
      thrown: true,
      errors: [error],
    },
  })
}


function findDefiniteExchangeFilterRejection({ errors, outcome } = {}) {
  if (outcome !== "REJECTED") {
    return undefined
  }
  return errors.find((error) =>
    error?.code === "DEFINITE_EXCHANGE_FILTER_REJECTED" &&
    error?.outcomeUnknown !== true)
}


export async function handleBrokerFailureResult({ context, candidate, brokerResult } = {}) {
  const { pendingOrder, purpose, ownership } = candidate
  const { errors, outcome } = classifyBrokerSubmissionFailure({
    pendingOrder,
    brokerResult,
  })
  const durableOutcome = await persistDurableSubmissionOutcome({
    context,
    order: pendingOrder,
    outcome,
    purpose,
    ownership,
  })
  if (!durableOutcome.ok) {
    await context.onSubmissionFailure({
      order: pendingOrder,
      errors: durableOutcome.errors,
      outcome: "UNKNOWN",
      ...getOwnershipMetadata({ ownership }),
    })
    return durableOutcome
  }
  const failureHandlingResult = await Promise.resolve()
    .then(() => context.onSubmissionFailure({
      order: pendingOrder,
      errors,
      outcome,
      ...getOwnershipMetadata({ ownership }),
    }))
    .catch((failureHandlingError) => toResult({ error: failureHandlingError }))
  if (failureHandlingResult?.ok === false) {
    return failureHandlingResult
  }
  const definiteFilterRejection = findDefiniteExchangeFilterRejection({
    errors,
    outcome,
  })
  if (definiteFilterRejection && typeof context.onOrderValidationFailure === "function") {
    const refreshResult = await context.onOrderValidationFailure({
      order: pendingOrder,
      error: definiteFilterRejection,
    })
    if (refreshResult?.ok === false) {
      return refreshResult
    }
  }
  const handledRejection = await context.onSubmissionRejection?.({
    order: pendingOrder,
    errors,
    outcome,
    failureHandlingResult,
    ownership,
  })
  return handledRejection ?? toResult({ errors })
}


export async function handleMismatchedAcknowledgement({ context, candidate } = {}) {
  const { pendingOrder, purpose, ownership } = candidate
  const error = new StrategyDecisionExecutionError({ code: STRATEGY_DECISION_EXECUTION_ERROR_CODES.BROKER_ACKNOWLEDGEMENT_CLIENT_ORDER_ID_MISMATCH,
message: "Broker acknowledgement clientOrderId does not match submitted order" })
  const durableOutcome = await persistDurableSubmissionOutcome({
    context,
    order: pendingOrder,
    outcome: "UNKNOWN",
    purpose,
    ownership,
  })
  if (!durableOutcome.ok) {
    await context.onSubmissionFailure({
      order: pendingOrder,
      errors: durableOutcome.errors,
      outcome: "UNKNOWN",
      ...getOwnershipMetadata({ ownership }),
    })
    return durableOutcome
  }
  await context.onSubmissionFailure({
    order: pendingOrder,
    error,
    outcome: "UNKNOWN",
    ...getOwnershipMetadata({ ownership }),
  })
  return toResult({ error })
}


export async function handleBrokerAcknowledgement({ context, candidate, acknowledgedOrder: brokerAcknowledgedOrder } = {}) {
  const { pendingOrder, purpose, ownership } = candidate
  const acknowledgedOrder = attachAcknowledgedOrderProviderIdentity({
    pendingOrder,
    brokerAcknowledgedOrder,
  })
  const durableOutcome = await persistDurableSubmissionOutcome({
    context,
    order: acknowledgedOrder,
    outcome: "ACKNOWLEDGED",
    purpose,
    ownership,
  })
  if (!durableOutcome.ok) {
    await context.onSubmissionFailure({
      order: pendingOrder,
      errors: durableOutcome.errors,
      outcome: "UNKNOWN",
      ...getOwnershipMetadata({ ownership }),
    })
    return durableOutcome
  }
  try {
    await context.onAcknowledgedOrder({
      order: acknowledgedOrder,
      ...getOwnershipMetadata({ ownership }),
    })
  } catch (error) {
    await context.onSubmissionFailure({
      order: pendingOrder,
      error,
      outcome: "UNKNOWN",
      ...getOwnershipMetadata({ ownership }),
    })
    throw error
  }
  return toResult({ data: { order: acknowledgedOrder } })
}


export function getFinalSubmissionDeferral({ context, candidate }) {
  try {
    return {
      deferral: context.getSubmissionDeferral({
        order: candidate.pendingOrder,
        purpose: candidate.purpose,
        ...getOwnershipMetadata({ ownership: candidate.ownership }),
      }),
    }
  } catch (error) {
    return {
      error,
      deferral: {
        reason: "SUBMISSION_GATE_ERROR",
        details: { errorName: error.name },
      },
    }
  }
}
