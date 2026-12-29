import { StrategyDecisionExecutionError, STRATEGY_DECISION_EXECUTION_ERROR_CODES } from "../errors/strategy-decision-execution-error.js"
import { toResult } from "@coinzilla/utils"
import { traceExecutionDiagnostic, getOwnershipMetadata } from "./execution-context.js"
import { deferRegisteredSubmission, deferUnregisteredSubmission, hasConflictingSubmissionOwnership, createSubmissionCandidateWithRegisteredOwnership, handlePostRegistrationDeferral } from "./submission-deferral.js"

async function persistDurableSubmissionIntent({ context, candidate } = {}) {
  const { pendingOrder, purpose, ownership } = candidate
  try {
    traceExecutionDiagnostic({ context,
       stage: "durable_intent.request",
       order: pendingOrder,
       purpose,
       ownership })
    const result = await context.onDurableSubmissionIntent({
      order: pendingOrder,
      purpose,
      ...getOwnershipMetadata({ ownership }),
    })
    traceExecutionDiagnostic({ context,
       stage: "durable_intent.response",
       order: pendingOrder,
       purpose,
       ownership,
       durable: result?.data?.durable === true,
       ok: result?.ok === true })
    if (result?.ok !== true || result.data?.durable !== true) {
      return toResult({
        errors: result?.errors?.length
          ? result.errors
          : [new StrategyDecisionExecutionError({ code: STRATEGY_DECISION_EXECUTION_ERROR_CODES.DURABLE_SUBMISSION_INTENT_NOT_ACKNOWLEDGED,
message: "Durable order-submission intent was not acknowledged" })],
      })
    }
    return result
  } catch (error) {
    traceExecutionDiagnostic({
      context,
      stage: "durable_intent.error",
      order: pendingOrder,
      purpose,
      ownership,
      error: {
        name: error?.name,
        code: error?.code,
      },
    })
    return toResult({ error })
  }
}


async function handleSubmissionIntentValidationFailure({ context, candidate, durableIntent, validationFailure } = {}) {
  const explanation = `REASON: ${candidate.pendingOrder.side} submission rejected because durable submission-intent validation failed: ${validationFailure.message}. No broker request was attempted.`
  traceExecutionDiagnostic({
    context,
    stage: "durable_intent.validation_rejected",
    order: candidate.pendingOrder,
    purpose: candidate.purpose,
    ownership: candidate.ownership,
    reasonCode: validationFailure.code ?? "SUBMISSION_INTENT_VALIDATION_FAILED",
    explanation,
    failureClass: "VALIDATION",
  })
  await context.onOrderValidationFailure({
    order: candidate.pendingOrder,
    errors: durableIntent.errors,
    error: validationFailure,
    stage: "SUBMISSION_INTENT",
    reasonCode: validationFailure.code ?? "SUBMISSION_INTENT_VALIDATION_FAILED",
    explanation,
    ...getOwnershipMetadata({ ownership: candidate.ownership }),
  })
  return toResult({
    data: {
      rejected: true,
      reasonCode: validationFailure.code ?? "SUBMISSION_INTENT_VALIDATION_FAILED",
      explanation,
      failureClass: "VALIDATION",
      retrySafe: false,
    },
    errors: durableIntent.errors,
  })
}


async function handleDurableSubmissionIntentFailure({ context, candidate, durableIntent } = {}) {
  const validationFailure = durableIntent.errors?.find(
    (error) => error?.failureClass === "VALIDATION",
  )
  if (validationFailure) {
    return handleSubmissionIntentValidationFailure({
      context,
      candidate,
      durableIntent,
      validationFailure,
    })
  }
  const persistenceFailure = durableIntent.errors?.[0]
  return deferRegisteredSubmission({
    context,
    candidate,
    errors: durableIntent.errors,
    reason: persistenceFailure?.outcomeUnknown
      ? "DURABLE_SUBMISSION_INTENT_COMMIT_UNKNOWN"
      : "DURABLE_SUBMISSION_INTENT_NOT_COMMITTED",
    explanation: persistenceFailure?.outcomeUnknown
      ? "REASON: Submission deferred because the durable intent commit outcome is uncertain; no broker request was attempted and the order must not be retried until storage state is reconciled."
      : "REASON: Submission deferred because the durable submission intent could not be committed; no broker submission was attempted.",
  })
}


async function persistPreparedSubmission({ context, candidate } = {}) {
  if (context.onDurableSubmissionIntent) {
    const durableIntent = await persistDurableSubmissionIntent({
      context,
      candidate,
    })
    if (!durableIntent.ok) {
      return handleDurableSubmissionIntentFailure({
        context,
        candidate,
        durableIntent,
      })
    }
  }
  return toResult({
    data: {
      ready: true,
      candidate,
    },
  })
}


async function registerPendingOrder({ context, candidate }) {
  traceExecutionDiagnostic({
    context,
    stage: "pending_order.registration.request",
    order: candidate.pendingOrder,
    purpose: candidate.purpose,
    ownership: candidate.ownership,
  })
  let registration
  try {
    registration = await context.onPendingOrder({
      order: candidate.pendingOrder,
      purpose: candidate.purpose,
      sellPlan: candidate.sellPlan,
      ...getOwnershipMetadata({ ownership: candidate.ownership }),
    })
  } catch (error) {
    traceExecutionDiagnostic({
      context,
      stage: "pending_order.registration.error",
      order: candidate.pendingOrder,
      purpose: candidate.purpose,
      ownership: candidate.ownership,
      error: {
        name: error?.name,
        code: error?.code,
      },
    })
    throw error
  }
  const registeredOwnership = registration?.ownership
  traceExecutionDiagnostic({
    context,
    stage: "pending_order.registration.result",
    order: candidate.pendingOrder,
    ownership: registeredOwnership ?? candidate.ownership,
    registered: registration !== undefined,
  })
  return registeredOwnership
}


async function prepareRegisteredSubmission({ context, candidate }) {
  const registeredOwnership = await registerPendingOrder({
    context,
    candidate,
  })
  const submissionCandidate = createSubmissionCandidateWithRegisteredOwnership({
    candidate,
    registeredOwnership,
  })
  if (hasConflictingSubmissionOwnership({
    candidate: candidate.ownership,
    registeredOwnership,
  })) {
    const error = new StrategyDecisionExecutionError({ code: STRATEGY_DECISION_EXECUTION_ERROR_CODES.PENDING_ORDER_OWNERSHIP_CONFLICT,
message: "REASON: Pending order registration returned conflicting strategy ownership; broker placement was not attempted." })
    return deferRegisteredSubmission({
      context,
      candidate: submissionCandidate,
      errors: [error],
      reason: "SUBMISSION_OWNERSHIP_CONFLICT",
    })
  }
  const preparedSubmission = await persistPreparedSubmission({
    context,
    candidate: submissionCandidate,
  })
  if (!preparedSubmission.ok || preparedSubmission.data?.ready !== true) {
    return preparedSubmission
  }
  const postRegistrationResult = await handlePostRegistrationDeferral({
    context,
    candidate: submissionCandidate,
  })
  if (postRegistrationResult) {
    traceExecutionDiagnostic({
      context,
      stage: "submission.deferred_after_registration",
      order: submissionCandidate.pendingOrder,
      ownership: submissionCandidate.ownership,
      deferred: true,
    })
    return postRegistrationResult
  }
  context.markCurrentProcessClientOrderId(submissionCandidate.pendingOrder.clientOrderId)
  return preparedSubmission
}


export async function preparePendingSubmission({ context, candidate } = {}) {
  traceExecutionDiagnostic({
    context,
    stage: "pre_submission.gates",
    order: candidate.pendingOrder,
    purpose: candidate.purpose,
    ownership: candidate.ownership,
    sellPlan: candidate.sellPlan ?? null,
  })
  const initialDeferral = context.getSubmissionDeferral({
    order: candidate.pendingOrder,
    purpose: candidate.purpose,
    ...getOwnershipMetadata({ ownership: candidate.ownership }),
  })
  if (initialDeferral) {
    traceExecutionDiagnostic({
      context,
      stage: "submission.deferred_before_registration",
      order: candidate.pendingOrder,
      ownership: candidate.ownership,
      reason: initialDeferral.reason,
      reasonCode: /^[A-Z0-9_]{1,80}$/.test(initialDeferral.reason)
        ? initialDeferral.reason
        : null,
      details: initialDeferral.details,
    })
    return deferUnregisteredSubmission({
      context,
      candidate,
      deferral: initialDeferral,
    })
  }
  return prepareRegisteredSubmission({
    context,
    candidate,
  })
}
