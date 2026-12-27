import {
  classifySubmissionFailure,
  refreshFiltersAfterDefiniteBrokerRejection,
} from "../../../../use-cases/submission-failure-handling.js"
import { HARVESTER_EVENT_NAMES } from "../../../../application/events/event-names.js"
import {
  mapOrderSubmissionDeferredData,
  mapOrderSubmissionFailedData,
} from "../../../../application/events/lifecycle-event-dtos.js"
import { publishLifecycleEvent } from "../../../../application/events/publish-lifecycle-event.js"
import { logOrderLifecycle } from "../../../../application/logging/order-lifecycle-log.js"
import {
  createConservativeOrderSubmissionLifecycleError,
  CONSERVATIVE_ORDER_SUBMISSION_LIFECYCLE_ERROR_CODES,
} from "./order-submission-lifecycle-error.js"

function getSubmissionEvidencePublicationError({ publication } = {}) {
  if (publication?.ok === true) {
    return undefined
  }
  return publication?.errors?.[0] ?? createConservativeOrderSubmissionLifecycleError({ code: CONSERVATIVE_ORDER_SUBMISSION_LIFECYCLE_ERROR_CODES.LIFECYCLE_EVIDENCE_PUBLICATION_FAILED,
message: "Submission lifecycle evidence publication failed" })
}

function getSubmissionEvidenceFlushError({ flushed } = {}) {
  if (flushed?.ok === true && flushed?.durable === true) {
    return undefined
  }
  return flushed?.errors?.[0] ?? createConservativeOrderSubmissionLifecycleError({ code: CONSERVATIVE_ORDER_SUBMISSION_LIFECYCLE_ERROR_CODES.LIFECYCLE_EVIDENCE_NOT_DURABLE,
message: "Submission lifecycle evidence was not durably journaled" })
}

export async function persistSubmissionEvidence({ eventPublisher, publication } = {}) {
  const publicationError = getSubmissionEvidencePublicationError({ publication })
  if (publicationError) {
    return publicationError
  }
  if (typeof eventPublisher?.flushWrites !== "function") {
    return createConservativeOrderSubmissionLifecycleError({ code: CONSERVATIVE_ORDER_SUBMISSION_LIFECYCLE_ERROR_CODES.DURABLE_JOURNAL_FLUSH_CAPABILITY_MISSING,
message: "Submission lifecycle evidence requires a write-only durable Journal flush capability" })
  }
  try {
    return getSubmissionEvidenceFlushError({
      flushed: await eventPublisher.flushWrites(),
    })
  } catch (error) {
    return error
  }
}

export export function publishSubmissionFailure({
  eventPublisher,
  order,
  ownership,
  outcome,
  error,
  reasonCode,
  explanation,
}) {
  const resolvedReasonCode = reasonCode
    ?? error?.code
    ?? (outcome === "UNKNOWN"
      ? "BROKER_SUBMISSION_OUTCOME_UNKNOWN"
      : "BROKER_SUBMISSION_REJECTED")
  const resolvedExplanation = explanation
    ?? (outcome === "UNKNOWN"
      ? `REASON: ${order.side} submission outcome is unknown after the broker request; the order remains UNKNOWN and is not retried until reconciliation.`
      : `REASON: ${order.side} submission rejected because ${error?.message ?? "the broker rejected the order"}.`)
  return publishLifecycleEvent({
    eventPublisher,
    eventName: HARVESTER_EVENT_NAMES.ORDER_SUBMISSION_FAILED,
    dataResult: mapOrderSubmissionFailedData({
      order,
      ownership,
      outcome,
      error,
      reasonCode: resolvedReasonCode,
      explanation: resolvedExplanation,
    }),
  })
}

function handleDefiniteSubmissionRejection({
  state,
  order,
  ownership,
  logger,
  definitePostOnlyRejection,
}) {
  const removal = state.registry.removePending({ clientOrderId: order.clientOrderId })
  if (!removal.removed) {
    throw createConservativeOrderSubmissionLifecycleError({ code: CONSERVATIVE_ORDER_SUBMISSION_LIFECYCLE_ERROR_CODES.DEFINITE_REJECTION_PENDING_ORDER_REMOVAL_FORBIDDEN,
message: "Cannot remove a definitively rejected pending order" })
  }
  state.registry = removal.registry
  logOrderLifecycle({
    logger,
    order,
    ownership,
    status: "REJECTED",
  })
  if (definitePostOnlyRejection) {
    state.books.delete(order.market.symbol)
  }
  state.deferredEvaluations.add(order.market.symbol)
}

async function handleUnknownSubmissionFailure({
  state,
  order,
  outcome,
  submissionError,
  ownership,
  logger,
  pause,
}) {
  const unknownResult = state.registry.markUnknown({ clientOrderId: order.clientOrderId })
  if (!unknownResult.ok) {
    throw unknownResult.errors[0] ?? createConservativeOrderSubmissionLifecycleError({ code: CONSERVATIVE_ORDER_SUBMISSION_LIFECYCLE_ERROR_CODES.UNKNOWN_SUBMISSION_OUTCOME_NOT_RETAINED,
message: "Unable to retain an uncertain submission as UNKNOWN" })
  }
  state.registry = unknownResult.data.registry
  const unknownOrder = state.registry.getOrder({ clientOrderId: order.clientOrderId }) ??
    unknownResult.data.order ?? order
  logOrderLifecycle({
    logger,
    order: unknownOrder,
    ownership: state.registry.getOwnership({ clientOrderId: order.clientOrderId }) ?? ownership,
    status: "UNKNOWN",
  })
  await pause({
    symbol: order.market.symbol,
    reason: `ORDER_SUBMISSION_${outcome}`,
    error: submissionError,
  })
}

async function persistConservativeSubmissionFailure({
  eventPublisher,
  order,
  ownership,
  classification,
  outcome,
  submissionError,
} = {}) {
  const failurePublication = await publishSubmissionFailure({
    eventPublisher,
    order,
    ownership,
    outcome: classification.definiteRejection ? "REJECTED" : outcome,
    error: submissionError,
  })
  const persistenceError = await persistSubmissionEvidence({
    eventPublisher,
    publication: failurePublication,
  })
  if (persistenceError) {
    throw persistenceError
  }
}

async function handleConservativeSubmissionFailure({
  state,
  pause,
  eventPublisher,
  logger,
  pairs,
  getCurrentMarketMetadata,
  refreshMarketMetadata,
  order,
  error,
  errors,
  outcome,
} = {}) {
  const submissionError = error ?? errors?.[0]
  const classification = classifySubmissionFailure({
    order,
    error: submissionError,
  })
  const ownership = state.registry.getOwnership({
    clientOrderId: order.clientOrderId,
  })
  await persistConservativeSubmissionFailure({
    eventPublisher,
    order,
    ownership,
    classification,
    outcome,
    submissionError,
  })
  if (classification.definiteRejection) {
    handleDefiniteSubmissionRejection({
      state,
      order,
      ownership,
      logger,
      definitePostOnlyRejection: classification.definitePostOnlyRejection,
    })
    if (classification.definiteFilterRejection) {
      await refreshFiltersAfterDefiniteBrokerRejection({
        order,
        pairs,
        getCurrentMarketMetadata,
        refreshMarketMetadata,
        pause,
      })
    }
    return
  }
  await handleUnknownSubmissionFailure({
    state,
    order,
    outcome,
    submissionError,
    ownership,
    logger,
    pause,
  })
}

export function createSubmissionFailureCallbacks(dependencies = {}) {
  return {
    onSubmissionFailure: (input) => handleConservativeSubmissionFailure({
      ...dependencies,
      ...input,
    }),
  }
}

export export function publishSubmissionDeferral({
  eventPublisher,
  order,
  reason,
  purpose,
  registered,
  explanation,
} = {}) {
  const dataResult = mapOrderSubmissionDeferredData({
    order,
    reason,
    purpose,
    registered,
    explanation,
  })
  if (dataResult?.ok !== true) {
    publishLifecycleEvent({
      eventPublisher,
      eventName: HARVESTER_EVENT_NAMES.ORDER_SUBMISSION_DEFERRED,
      dataResult,
    })
    throw dataResult?.errors?.[0] ?? new TypeError("Local submission deferral evidence is invalid")
  }
  return publishLifecycleEvent({
    eventPublisher,
    eventName: HARVESTER_EVENT_NAMES.ORDER_SUBMISSION_DEFERRED,
    dataResult,
  })
}
