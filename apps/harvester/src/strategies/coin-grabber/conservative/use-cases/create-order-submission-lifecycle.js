import { StrategyId } from "../../../../shared/domain/strategy-ids.js"
import { createPositionId } from "../../../../domain/portfolio/position.js"
import { validateConservativeSubmissionOwnership } from "../domain/submission-ownership.js"
import {
  classifySubmissionFailure,
  refreshFiltersAfterDefiniteBrokerRejection,
} from "../../../../use-cases/submission-failure-handling.js"
import { HARVESTER_EVENT_NAMES } from "../../../../application/events/event-names.js"
import {
  mapOrderSubmissionDeferredData,
  mapOrderSubmissionFailedData,
  mapOrderSubmissionRequestedData,
  mapOrderSubmittedData,
} from "../../../../application/events/lifecycle-event-dtos.js"
import { publishLifecycleEvent } from "../../../../application/events/publish-lifecycle-event.js"
import { logOrderLifecycle } from "../../../../application/logging/order-lifecycle-log.js"

import { createConservativeOrderSubmissionLifecycleError, CONSERVATIVE_ORDER_SUBMISSION_LIFECYCLE_ERROR_CODES } from "./order-submission-lifecycle-error.js"
function resolvePendingOrderOwnership({ order, purpose, ownership } = {}) {
  const resolvedPurpose = ownership?.purpose ?? purpose ??
    (order.side === "BUY" ? "CONSERVATIVE_BUY" : "CONSERVATIVE_SELL")
  return validateConservativeSubmissionOwnership({
    order,
    purpose: resolvedPurpose,
    ownership: {
      strategyId: ownership?.strategyId ?? StrategyId.COIN_GRABBER,
      positionId: ownership?.positionId ?? createPositionId({
        marketId: order.market.id,
        strategyId: StrategyId.COIN_GRABBER,
      }),
      purpose: resolvedPurpose,
      ...(ownership?.cycleId === undefined ? {} : { cycleId: ownership.cycleId }),
    },
  })
}

function registerPendingOrderOwnership({ state, order, normalizedOwnership } = {}) {
  state.registry = state.registry.registerPending({
    order,
    ownership: normalizedOwnership,
  }).registry
  const registeredOwnership = state.registry.getOwnership({
    clientOrderId: order.clientOrderId,
  })
  if (!registeredOwnership) {
    throw createConservativeOrderSubmissionLifecycleError({ code: CONSERVATIVE_ORDER_SUBMISSION_LIFECYCLE_ERROR_CODES.PENDING_ORDER_OWNERSHIP_NOT_RETAINED,
message: "Pending order registration did not retain its strategy ownership" })
  }
  return registeredOwnership
}

async function persistPendingOrderIntent({
  order,
  registeredOwnership,
  publishDurableIntent,
  pause,
} = {}) {
  const persisted = await publishDurableIntent({
    eventName: HARVESTER_EVENT_NAMES.ORDER_SUBMISSION_REQUESTED,
    reasonCode: "DURABLE_SUBMISSION_INTENT_NOT_COMMITTED",
    dataResult: mapOrderSubmissionRequestedData({
      order,
      ownership: registeredOwnership,
    }),
  })
  if (persisted.ok) {
    return
  }
  const error = persisted.errors?.[0] ??
    createConservativeOrderSubmissionLifecycleError({ code: CONSERVATIVE_ORDER_SUBMISSION_LIFECYCLE_ERROR_CODES.ORDER_INTENT_NOT_DURABLE,
message: "Order intent was not durably journaled; broker submission was not attempted" })
  await pause({
    symbol: order.market.symbol,
    reason: "DURABLE_SUBMISSION_INTENT_NOT_COMMITTED",
    error,
  })
  throw error
}

function createPendingOrderLifecycleHandler({ state, publishDurableIntent, pause, logger } = {}) {
  return async ({ order, purpose, ownership } = {}) => {
    if (order.side === "SELL") {
      state.completedRecoverySellSymbols.delete(order.market.symbol)
      state.completedRecoverySellOrdersBySymbol.delete(order.market.symbol)
    }
    const normalizedOwnership = resolvePendingOrderOwnership({
      order,
      purpose,
      ownership,
    })
    const registeredOwnership = registerPendingOrderOwnership({
      state,
      order,
      normalizedOwnership,
    })
    try {
      await persistPendingOrderIntent({
        order,
        registeredOwnership,
        publishDurableIntent,
        pause,
      })
    } catch (error) {
      const removal = state.registry.removePending({
        clientOrderId: order.clientOrderId,
      })
      if (removal.removed) {
        state.registry = removal.registry
      }
      throw error
    }
    logOrderLifecycle({
      logger,
      order,
      ownership: registeredOwnership,
      status: "PENDING",
      detail: "Local PENDING registration; Operational State Store intent and broker placement are not yet confirmed",
    })
    return {
      ownership: registeredOwnership,
    }
  }
}

function createAcknowledgedOrderLifecycleHandler({
  state,
  eventPublisher,
  reconcileFilledAcknowledgement,
  logger,
} = {}) {
  return async ({ order }) => {
    if (order.status === "FILLED") {
      const registered = state.registry.orders.some(
        (item) => item.clientOrderId === order.clientOrderId,
      )
      if (!registered) {
        throw createConservativeOrderSubmissionLifecycleError({ code: CONSERVATIVE_ORDER_SUBMISSION_LIFECYCLE_ERROR_CODES.BROKER_ACKNOWLEDGED_ORDER_UNREGISTERED,
message: "Broker acknowledged an unregistered Harvester order" })
      }
      state.registry = state.registry.attachAcknowledgedBrokerOrderId({ order }).registry
    } else {
      const update = state.registry.applyUpdate({ order })
      if (update.unknown) {
        throw createConservativeOrderSubmissionLifecycleError({ code: CONSERVATIVE_ORDER_SUBMISSION_LIFECYCLE_ERROR_CODES.BROKER_ACKNOWLEDGED_ORDER_UNREGISTERED,
message: "Broker acknowledged an unregistered Harvester order" })
      }
      state.registry = update.registry
    }
    const ownership = state.registry.getOwnership({
      clientOrderId: order.clientOrderId,
      brokerOrderId: order.brokerOrderId,
      marketId: order.market.id,
    })
    publishLifecycleEvent({
      eventPublisher,
      eventName: HARVESTER_EVENT_NAMES.ORDER_SUBMITTED,
      dataResult: mapOrderSubmittedData({
        order,
        ownership,
      }),
    })
    const acceptedOrder = state.registry.getOrder({
      clientOrderId: order.clientOrderId,
    }) ?? order
    logOrderLifecycle({
      logger,
      order: acceptedOrder,
      ownership,
      status: "ACCEPTED",
    })
    const reconciliation = await reconcileFilledAcknowledgement({ order })
    if (!reconciliation.ok) {
      throw reconciliation.errors?.[0] ?? createConservativeOrderSubmissionLifecycleError({ code: CONSERVATIVE_ORDER_SUBMISSION_LIFECYCLE_ERROR_CODES.FILLED_ACK_RECONCILIATION_FAILED,
message: "FILLED acknowledgement reconciliation failed" })
    }
  }
}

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

async function persistSubmissionEvidence({ eventPublisher, publication } = {}) {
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

function publishDeferredOrderEvidence({ eventPublisher, order, purpose, registered, reason, recoverySell, explanation } = {}) {
  try {
    const publication = publishSubmissionDeferral({
      eventPublisher,
      order,
      reason: reason ?? "SUBMISSION_NOT_ALLOWED",
      explanation,
      ...(recoverySell
        ? {
          purpose,
          registered,
        }
        : {}),
    })
    return { publication }
  } catch (publicationError) {
    return { publicationError }
  }
}

function getRecoverySellDeferralPublicationError({ publication } = {}) {
  if (publication?.ok === true) {
    return undefined
  }
  return publication?.errors?.[0] ?? createConservativeOrderSubmissionLifecycleError({ code: CONSERVATIVE_ORDER_SUBMISSION_LIFECYCLE_ERROR_CODES.RECOVERY_SELL_DEFERRAL_EVIDENCE_PUBLICATION_FAILED,
message: "REASON: Recovery SELL deferral evidence publication failed." })
}

function getRecoverySellDeferralFlushError({ flushed } = {}) {
  if (flushed?.ok === true && flushed?.durable === true) {
    return undefined
  }
  return flushed?.errors?.[0] ?? createConservativeOrderSubmissionLifecycleError({ code: CONSERVATIVE_ORDER_SUBMISSION_LIFECYCLE_ERROR_CODES.RECOVERY_SELL_DEFERRAL_EVIDENCE_NOT_DURABLE,
message: "REASON: Recovery SELL deferral evidence was not durably journaled." })
}

async function persistRecoverySellDeferralEvidence({ eventPublisher, publication } = {}) {
  const publicationError = getRecoverySellDeferralPublicationError({ publication })
  if (publicationError) {
    return publicationError
  }
  if (typeof eventPublisher?.flushWrites !== "function") {
    return createConservativeOrderSubmissionLifecycleError({ code: CONSERVATIVE_ORDER_SUBMISSION_LIFECYCLE_ERROR_CODES.DURABLE_JOURNAL_FLUSH_CAPABILITY_MISSING,
message: "REASON: Recovery SELL deferral evidence requires a write-only durable Journal flush capability." })
  }
  try {
    return getRecoverySellDeferralFlushError({
      flushed: await eventPublisher.flushWrites(),
    })
  } catch (error) {
    return error
  }
}

function removeDeferredPendingOrder({ state, order, registered } = {}) {
  if (!registered) {
    return
  }
  const removal = state.registry.removePending({ clientOrderId: order.clientOrderId })
  if (!removal.removed) {
    throw createConservativeOrderSubmissionLifecycleError({ code: CONSERVATIVE_ORDER_SUBMISSION_LIFECYCLE_ERROR_CODES.DEFERRED_PENDING_ORDER_REMOVAL_FORBIDDEN,
message: "Cannot remove a pending order deferred before broker submission" })
  }
  state.registry = removal.registry
}

function isDurableSubmissionIntentDeferral(reason) {
  return reason === "DURABLE_SUBMISSION_INTENT_NOT_COMMITTED" ||
    reason === "DURABLE_SUBMISSION_INTENT_COMMIT_UNKNOWN"
}


function resolveDeferredSubmissionIntentError({ reason, error, errors } = {}) {
  if (!isDurableSubmissionIntentDeferral(reason)) {
    return undefined
  }
  return error ?? errors?.[0] ??
    createConservativeOrderSubmissionLifecycleError({ code: CONSERVATIVE_ORDER_SUBMISSION_LIFECYCLE_ERROR_CODES.DURABLE_INTENT_NOT_CONFIRMED,
message: "Durable order-submission intent was not confirmed" })
}

async function pauseDeferredSubmission({ pause, order, reason, explanation, error } = {}) {
  if (!error) {
    return
  }
  await pause({
    symbol: order.market.symbol,
    reason: reason ?? "RECOVERY_SELL_DEFERRAL_EVIDENCE_PERSISTENCE_FAILED",
    explanation,
    error,
  })
}

function createSubmissionDeferredHandler({ state, pause, eventPublisher } = {}) {
  return async ({ order, registered, purpose, reason, explanation, errors, error } = {}) => {
    const recoverySell = order.side === "SELL" && purpose === "RECOVERY_SELL"
    const publicationResult = registered || recoverySell
      ? publishDeferredOrderEvidence({
        eventPublisher,
        order,
        purpose,
        registered,
        reason,
        recoverySell,
        explanation,
      })
      : {}
    removeDeferredPendingOrder({
      state,
      order,
      registered,
    })
    state.deferredEvaluations.add(order.market.symbol)
    const persistenceError = publicationResult.publicationError ??
      (recoverySell
        ? await persistRecoverySellDeferralEvidence({
          eventPublisher,
          publication: publicationResult.publication,
        })
        : undefined)
    const intentError = resolveDeferredSubmissionIntentError({
      reason,
      error,
      errors,
    })
    let pauseReason = reason
    if (!intentError && persistenceError) {
      pauseReason = "RECOVERY_SELL_DEFERRAL_EVIDENCE_PERSISTENCE_FAILED"
    }
    await pauseDeferredSubmission({
      pause,
      order,
      reason: pauseReason,
      explanation,
      error: intentError ?? persistenceError,
    })
    if (persistenceError) {
      throw persistenceError
    }
  }
}

function resolveValidationFailureError({ error, errors } = {}) {
  return error ?? errors?.[0] ??
    createConservativeOrderSubmissionLifecycleError({ code: CONSERVATIVE_ORDER_SUBMISSION_LIFECYCLE_ERROR_CODES.VALIDATION_FAILURE_DETAIL_MISSING,
message: "Conservative order validation failed without an error detail." })
}

function getConservativeValidationFailureSymbol({ order } = {}) {
  const symbol = order?.market?.symbol
  if (!symbol) {
    throw new TypeError("Conservative order validation failure requires a market symbol.")
  }
  return symbol
}

function removeRejectedConservativePendingOrder({ state, order, logger, symbol } = {}) {
  const registeredOrder = state.registry.getOrder({ clientOrderId: order.clientOrderId })
  if (registeredOrder?.status !== "PENDING") {
    return undefined
  }
  const ownership = state.registry.getOwnership({ clientOrderId: order.clientOrderId })
  const removal = state.registry.removePending({ clientOrderId: order.clientOrderId })
  if (!removal.removed) {
    throw createConservativeOrderSubmissionLifecycleError({ code: CONSERVATIVE_ORDER_SUBMISSION_LIFECYCLE_ERROR_CODES.REJECTED_PENDING_ORDER_RELEASE_FAILED,
message: "Conservative rejected submission could not release its pending order registration." })
  }
  state.registry = removal.registry
  state.deferredEvaluations.add(symbol)
  logOrderLifecycle({
    logger,
    order: registeredOrder,
    ownership,
    status: "REJECTED",
  })
  return {
    registeredOrder,
    ownership,
  }
}

function resolveConservativeValidationReason({ reasonCode, validationError, stage } = {}) {
  return {
    reason: stage === "SUBMISSION_INTENT"
      ? "SUBMISSION_INTENT_VALIDATION_FAILED"
      : "STRATEGY_ORDER_VALIDATION_FAILED",
    reasonCode: reasonCode ?? validationError?.code ?? "STRATEGY_ORDER_VALIDATION_FAILED",
    explanation: `REASON: Conservative order submission rejected because validation failed: ${validationError?.message ?? "no validation detail was provided"}. No broker request was attempted.`,
  }
}

async function persistConservativeValidationRejection({
  eventPublisher, order, registeredOrder, ownership, validationError, reasonCode, explanation,
} = {}) {
  const publication = await publishSubmissionFailure({
    eventPublisher,
    order: registeredOrder,
    ownership,
    outcome: "REJECTED",
    error: validationError,
    reasonCode: reasonCode ?? validationError?.code ?? "SUBMISSION_INTENT_VALIDATION_FAILED",
    explanation: explanation ?? `REASON: Conservative ${order.side} submission rejected because validation failed: ${validationError?.message ?? "no validation detail was provided"}. No broker request was attempted.`,
  })
  const persistenceError = await persistSubmissionEvidence({
    eventPublisher,
    publication,
  })
  if (persistenceError) {
    throw persistenceError
  }
}

async function pauseConservativeValidationFailure({
  pause, symbol, reason, reasonCode, explanation, validationError,
} = {}) {
  const result = await pause({
    symbol,
    reason,
    reasonCode,
    explanation,
    error: validationError,
  })
  if (result?.ok === false) {
    throw result.errors?.[0] ?? createConservativeOrderSubmissionLifecycleError({ code: CONSERVATIVE_ORDER_SUBMISSION_LIFECYCLE_ERROR_CODES.VALIDATION_FAILURE_PAUSE_NOT_CONFIRMED,
message: "Conservative validation-failure pause was not confirmed." })
  }
  return result
}

function createOrderValidationFailureHandler({ state, pause, eventPublisher, logger } = {}) {
  return async ({ order, error, errors, stage, reasonCode, explanation } = {}) => {
    const validationError = resolveValidationFailureError({
      error,
      errors,
    })
    const classification = classifySubmissionFailure({
      order,
      error: validationError,
    })
    if (classification.definiteFilterRejection) {
      return
    }
    const symbol = getConservativeValidationFailureSymbol({ order })
    const removed = removeRejectedConservativePendingOrder({
      state,
      order,
      logger,
      symbol,
    })
    if (removed) {
      await persistConservativeValidationRejection({
        eventPublisher,
        order,
        registeredOrder: removed.registeredOrder,
        ownership: removed.ownership,
        validationError,
        reasonCode,
        explanation,
      })
    }
    const reason = resolveConservativeValidationReason({
      reasonCode,
      validationError,
      stage,
    })
    await pauseConservativeValidationFailure({
      pause,
      symbol,
      reason: reason.reason,
      reasonCode: reason.reasonCode,
      explanation: explanation ?? reason.explanation,
      validationError,
    })
  }
}
function createSubmissionLifecycleCallbacks({
  state,
  publishDurableIntent,
  pause,
  eventPublisher,
  reconcileFilledAcknowledgement,
  logger,
} = {}) {
  return {
    onSubmissionDeferred: createSubmissionDeferredHandler({
      state,
      pause,
      eventPublisher,
    }),
    onPendingOrder: createPendingOrderLifecycleHandler({
      state,
      publishDurableIntent,
      pause,
      logger,
    }),
    onAcknowledgedOrder: createAcknowledgedOrderLifecycleHandler({
      state,
      eventPublisher,
      reconcileFilledAcknowledgement,
      logger,
    }),
    onOrderValidationFailure: createOrderValidationFailureHandler({
      state,
      pause,
      eventPublisher,
      logger,
    }),
  }
}

function publishSubmissionFailure({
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

function createSubmissionFailureCallbacks(dependencies = {}) {
  return {
    onSubmissionFailure: (input) => handleConservativeSubmissionFailure({
      ...dependencies,
      ...input,
    }),
  }
}

function publishSubmissionDeferral({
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

export function createConservativeOrderSubmissionLifecycle({
  state,
  publishDurableIntent,
  pause,
  eventPublisher,
  reconcileFilledAcknowledgement,
  logger,
  pairs,
  getCurrentMarketMetadata,
  refreshMarketMetadata,
} = {}) {
  return {
    ...createSubmissionLifecycleCallbacks({
      state,
      publishDurableIntent,
      pause,
      eventPublisher,
      reconcileFilledAcknowledgement,
      logger,
    }),
    ...createSubmissionFailureCallbacks({
      state,
      pause,
      eventPublisher,
      logger,
      pairs,
      getCurrentMarketMetadata,
      refreshMarketMetadata,
    }),
  }
}
