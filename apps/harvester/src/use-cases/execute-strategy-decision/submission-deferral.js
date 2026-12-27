import { StrategyDecisionExecutionError, STRATEGY_DECISION_EXECUTION_ERROR_CODES } from "../errors/strategy-decision-execution-error.js"
import { toResult } from "@coinzilla/utils"
import { traceExecutionDiagnostic, getOwnershipMetadata } from "./execution-context.js"
import { persistDurableSubmissionOutcome } from "./submission-outcome.js"


function resolveSubmissionDeferralExplanation({ order, deferral } = {}) {
  const suppliedExplanation = deferral?.explanation
  if (typeof suppliedExplanation === "string" && suppliedExplanation.startsWith("REASON: ")) {
    return suppliedExplanation
  }
  if (typeof suppliedExplanation === "string" && suppliedExplanation.trim()) {
    return `REASON: ${suppliedExplanation}`
  }
  return createSubmissionDeferralExplanation({
    order,
    reason: deferral?.reason,
    error: deferral?.error,
  })
}


export async function deferAfterDurableSubmissionIntent({
  context,
  candidate,
  deferral,
  error,
} = {}) {
  const { pendingOrder, purpose, ownership } = candidate
  const resolvedDeferral = {
    ...deferral,
    explanation: resolveSubmissionDeferralExplanation({
      order: pendingOrder,
      deferral,
    }),
  }
  const durableOutcome = await persistDurableSubmissionOutcome({
    context,
    order: pendingOrder,
    outcome: "REJECTED",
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
  await context.onSubmissionDeferred({
    order: pendingOrder,
    purpose,
    ...getOwnershipMetadata({ ownership }),
    registered: true,
    ...resolvedDeferral,
  })
  return error ? toResult({ error }) : toResult({
    data: {
      deferred: true,
      ...resolvedDeferral,
    },
  })
}


function resolveSubmissionFailureMetadata({ errors } = {}) {
  const failure = errors?.[0]
  return {
    failureClass: failure?.failureClass ?? "PERSISTENCE",
    retrySafe: failure?.retrySafe === true,
    outcomeUnknown: failure?.outcomeUnknown === true,
  }
}


function createSubmissionDeferralExplanation({ order, reason, error } = {}) {
  if (reason === "DURABLE_SUBMISSION_INTENT_COMMIT_UNKNOWN") {
    return "REASON: Submission deferred because the durable intent commit outcome is uncertain; no broker request was attempted and the order must not be retried until storage state is reconciled."
  }
  if (reason === "SUBMISSION_OWNERSHIP_CONFLICT") {
    return `REASON: ${order.side} submission was deferred because pending-order registration returned conflicting strategy ownership; broker placement was not attempted. Detail: ${error?.message ?? "ownership mismatch"}`
  }
  if (reason === "SUBMISSION_GATE_ERROR") {
    return `REASON: ${order.side} submission was deferred because the configured submission gate failed; broker placement was not attempted. Detail: ${error?.message ?? "unknown gate error"}`
  }
  if (error?.failureClass === "VALIDATION") {
    return `REASON: ${order.side} submission rejected because durable intent validation failed: ${error.message}. No broker request was attempted.`
  }
  if (reason === "DURABLE_SUBMISSION_INTENT_NOT_COMMITTED") {
    return "REASON: Submission deferred because the durable submission intent could not be committed; no broker submission was attempted."
  }
  return `REASON: ${order.side} submission was deferred because ${reason ?? "the submission gate did not authorize placement"}; broker placement was not attempted.`
}


function createRegisteredSubmissionDeferralResult({ reason, explanation, metadata, errors } = {}) {
  return toResult({
    data: {
      deferred: true,
      reason,
      explanation,
      ...metadata,
    },
    errors: errors?.length
      ? errors
      : [new StrategyDecisionExecutionError({ code: STRATEGY_DECISION_EXECUTION_ERROR_CODES.DURABLE_SUBMISSION_INTENT_NOT_ACKNOWLEDGED,
message: "REASON: Durable order-submission intent was not acknowledged; broker placement was not attempted." })],
  })
}


function createSubmissionDeferralEvidenceFailureResult({ errors, error } = {}) {
  return toResult({
    data: {
      deferred: false,
      reason: "SUBMISSION_DEFERRAL_EVIDENCE_FAILED",
      explanation: `REASON: Submission deferral could not be durably recorded because lifecycle evidence publication failed (${error.name}: ${error.message}); broker placement was not attempted.`,
    },
    errors: [...(errors ?? []), error],
  })
}


async function notifyRegisteredSubmissionDeferred({ context, candidate, reason, explanation, errors, metadata } = {}) {
  await context.onSubmissionDeferred({
    order: candidate.pendingOrder,
    purpose: candidate.purpose,
    ...getOwnershipMetadata({ ownership: candidate.ownership }),
    registered: true,
    reason,
    explanation,
    errors,
    error: errors?.[0],
    ...metadata,
  })
}


export async function deferRegisteredSubmission({ context, candidate, errors, reason, explanation } = {}) {
  const order = candidate.pendingOrder
  const resolvedReason = reason ?? "DURABLE_SUBMISSION_INTENT_NOT_COMMITTED"
  const metadata = resolveSubmissionFailureMetadata({ errors })
  const resolvedExplanation = explanation ??
    createSubmissionDeferralExplanation({
      order,
      reason: resolvedReason,
      error: errors?.[0],
    })
  traceExecutionDiagnostic({
    context,
    stage: "submission.deferred_before_broker",
    order,
    purpose: candidate.purpose,
    ownership: candidate.ownership,
    reasonCode: resolvedReason,
    explanation: resolvedExplanation,
    ...metadata,
  })
  try {
    await notifyRegisteredSubmissionDeferred({
      context,
      candidate,
      reason: resolvedReason,
      explanation: resolvedExplanation,
      errors,
      metadata,
    })
    return createRegisteredSubmissionDeferralResult({
      reason: resolvedReason,
      explanation: resolvedExplanation,
      metadata,
      errors,
    })
  } catch (error) {
    return createSubmissionDeferralEvidenceFailureResult({
      errors,
      error,
    })
  }
}


export async function deferUnregisteredSubmission({ context, candidate, deferral } = {}) {
  const { pendingOrder: order, purpose, ownership } = candidate
  const resolvedDeferral = {
    ...deferral,
    explanation: resolveSubmissionDeferralExplanation({
      order,
      deferral,
    }),
  }
  await context.onSubmissionDeferred({
    order,
    purpose,
    ...getOwnershipMetadata({ ownership }),
    registered: false,
    ...resolvedDeferral,
  })
  return toResult({
    data: {
      deferred: true,
      ...resolvedDeferral,
    },
  })
}


async function getPostRegistrationSubmissionDeferral({ context, candidate } = {}) {
  const { pendingOrder: order, purpose, ownership } = candidate
  try {
    return {
      deferral: context.getSubmissionDeferral({
        order,
        purpose,
        ...getOwnershipMetadata({ ownership }),
      }),
    }
  } catch (error) {
    await context.onSubmissionDeferred({
      order,
      purpose,
      ...getOwnershipMetadata({ ownership }),
      registered: true,
      reason: "SUBMISSION_GATE_ERROR",
      explanation: `REASON: Submission deferred because the configured submission gate threw ${error.name}: ${error.message}; broker placement was not attempted.`,
      details: { errorName: error.name },
    })
    return { error }
  }
}


export function hasConflictingSubmissionOwnership({ candidate, registeredOwnership } = {}) {
  if (candidate === undefined || registeredOwnership === undefined) {
    return false
  }
  return ["strategyId", "positionId", "purpose", "cycleId"].some((field) =>
    candidate[field] !== undefined &&
    registeredOwnership[field] !== undefined &&
    candidate[field] !== registeredOwnership[field])
}


export function createSubmissionCandidateWithRegisteredOwnership({ candidate, registeredOwnership } = {}) {
  if (registeredOwnership === undefined) {
    return candidate
  }
  return Object.freeze({
    ...candidate,
    purpose: candidate.purpose ?? registeredOwnership.purpose,
    ownership: registeredOwnership,
  })
}


export async function handlePostRegistrationDeferral({ context, candidate } = {}) {
  const postRegistration = await getPostRegistrationSubmissionDeferral({
    context,
    candidate,
  })
  if (postRegistration.error) {
    return toResult({
      error: postRegistration.error,
    })
  }
  if (!postRegistration.deferral) {
    return null
  }
  const resolvedDeferral = {
    ...postRegistration.deferral,
    explanation: resolveSubmissionDeferralExplanation({
      order: candidate.pendingOrder,
      deferral: postRegistration.deferral,
    }),
  }
  await context.onSubmissionDeferred({
    order: candidate.pendingOrder,
    purpose: candidate.purpose,
    ...getOwnershipMetadata({
      ownership: candidate.ownership,
    }),
    registered: true,
    ...resolvedDeferral,
  })
  return toResult({
    data: {
      deferred: true,
      ...resolvedDeferral,
    },
  })
}
