import { toResult } from "@coinzilla/utils"

function validateSubmissionIntent({ order, purpose, ownership, validateStrategySubmissionOwnership } = {}) {
  if (!order || typeof order !== "object" || Array.isArray(order)) {
    throw new TypeError("Order submission intent requires a canonical order.")
  }
  if (purpose !== null && (typeof purpose !== "string" || !purpose.trim())) {
    throw new TypeError("Order submission intent requires a non-empty strategy purpose or null.")
  }
  if (purpose !== null && typeof validateStrategySubmissionOwnership !== "function") {
    throw new TypeError("Strategy-owned submission intent requires the composed strategy ownership validator.")
  }
  if (typeof validateStrategySubmissionOwnership === "function") {
    validateStrategySubmissionOwnership({
      order,
      purpose,
      ownership,
    })
  } else if (ownership !== undefined) {
    throw new TypeError("Unowned submission intent cannot persist strategy ownership without the composed validator.")
  }
  return {
    order,
    purpose,
    ownership,
  }
}

function createClassifiedSubmissionIntentError({
  error,
  code,
  failureClass,
  retrySafe = false,
  outcomeUnknown = false,
} = {}) {
  const cause = error instanceof Error
    ? error
    : new Error(String(error ?? "Unknown submission-intent failure."))
  const classified = cause instanceof TypeError
    ? new TypeError(cause.message, {
      cause,
    })
    : new Error(cause.message, {
      cause,
    })
  classified.name = cause.name
  classified.code = code
  classified.failureClass = failureClass
  classified.retrySafe = retrySafe
  if (outcomeUnknown) {
    classified.outcomeUnknown = true
  }
  return classified
}

function createValidationFailure(error) {
  return createClassifiedSubmissionIntentError({
    error,
    code: "SUBMISSION_INTENT_VALIDATION_FAILED",
    failureClass: "VALIDATION",
  })
}

function createPersistenceFailure(error) {
  const sourceCode = error?.code
  const outcomeUnknown = [
    "DURABLE_FACTS_COMMIT_UNCERTAIN",
    "DURABLE_FACTS_INTEGRITY_FAILED",
    "DURABLE_FACTS_VERIFICATION_FAILED",
  ].includes(sourceCode)
  return createClassifiedSubmissionIntentError({
    error,
    code: "DURABLE_SUBMISSION_INTENT_PERSISTENCE_FAILED",
    failureClass: "PERSISTENCE",
    retrySafe: sourceCode === "DURABLE_FACTS_APPEND_FAILED" && !outcomeUnknown,
    outcomeUnknown,
  })
}

export async function recordOrderSubmissionIntent({
  operationalStateStore,
  order,
  purpose,
  ownership,
  validateStrategySubmissionOwnership,
} = {}) {
  let intent
  try {
    intent = validateSubmissionIntent({
      order,
      purpose,
      ownership,
      validateStrategySubmissionOwnership,
    })
  } catch (error) {
    return toResult({
      error: createValidationFailure(error),
    })
  }

  let result
  try {
    result = await operationalStateStore.append({
      factType: "ORDER_SUBMISSION_INTENT",
      data: intent,
    })
  } catch (error) {
    return toResult({
      error: createPersistenceFailure(error),
    })
  }

  if (result?.ok !== true || result.data?.durable !== true) {
    const error = result?.errors?.[0] ?? new Error(
      "Durable order submission intent was not confirmed.",
    )
    if (error instanceof TypeError) {
      return toResult({
        error: createValidationFailure(error),
      })
    }
    return toResult({
      error: createPersistenceFailure(error),
    })
  }

  return result
}
