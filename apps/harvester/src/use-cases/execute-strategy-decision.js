import { randomUUID } from "node:crypto"
import { CanonicalOrder } from "@coinzilla/entities"
import { toResult } from "@coinzilla/utils"
import { createPendingCanonicalOrder } from "../domain/orders/create-pending-canonical-order.js"
import { assertProviderIdentityMatches, hasProviderIdentity } from "../domain/orders/provider-provenance.js"
import { validateOrderAgainstTradingRules } from "../domain/orders/validate-order-against-trading-rules.js"

import { StrategyDecisionExecutionError, STRATEGY_DECISION_EXECUTION_ERROR_CODES } from "./errors/strategy-decision-execution-error.js"
function traceExecutionDiagnostic({ context, stage, ...details } = {}) {
  try {
    context.onExecutionDiagnostic?.({
      stage,
      ...details,
    })
  } catch {
    // Strategy diagnostics are observational and must never affect submission.
  }
}

function getOwnershipMetadata({ ownership } = {}) {
  return ownership === undefined ? {} : { ownership }
}

function createSubmissionDeferralResolver({ canSubmit } = {}) {
  return ({ order, purpose, ownership } = {}) => {
    const gate = canSubmit({
      order,
      purpose,
      ...getOwnershipMetadata({ ownership }),
    })
    if (gate === true) {return null}
    if (gate === false) {
      throw new TypeError("canSubmit returned false without a diagnostic REASON; blocked submissions must return { allowed: false, reason, explanation, details }")
    }
    if (!gate || typeof gate !== "object" || Array.isArray(gate) || typeof gate.allowed !== "boolean") {
      throw new TypeError("canSubmit must return a boolean or a structured { allowed, reason, explanation, details } result")
    }
    if (gate.allowed) {return null}
    if (typeof gate.reason !== "string" || !gate.reason.trim()) {
      throw new TypeError("A deferred submission gate must provide a non-empty reason")
    }
    if (typeof gate.explanation !== "string" || !gate.explanation.startsWith("REASON: ")) {
      throw new TypeError("A deferred submission gate must provide a human-readable REASON explanation")
    }
    return {
      reason: gate.reason.trim(),
      explanation: gate.explanation,
      details: gate.details,
    }
  }
}

function resolveProviderIdentity({ broker, onDurableSubmissionIntent }) {
  const providerIdentity = {
    providerInstanceId: broker.providerInstanceId,
    providerType: broker.providerType,
    accountId: broker.accountId,
  }
  if (onDurableSubmissionIntent && !hasProviderIdentity({ value: providerIdentity })) {
    throw new TypeError("Durable order submission requires broker providerInstanceId, providerType and accountId metadata")
  }
  return providerIdentity
}

function attachAcknowledgedOrderProviderIdentity({ pendingOrder, brokerAcknowledgedOrder }) {
  if (pendingOrder.providerInstanceId === undefined) {
    return brokerAcknowledgedOrder
  }
  assertProviderIdentityMatches({
    expected: pendingOrder,
    actual: brokerAcknowledgedOrder,
    allowMissingActual: true,
    context: "Broker acknowledgement provider identity",
  })
  return new CanonicalOrder({
    clientOrderId: brokerAcknowledgedOrder.clientOrderId,
    brokerOrderId: brokerAcknowledgedOrder.brokerOrderId,
    providerInstanceId: pendingOrder.providerInstanceId,
    providerType: pendingOrder.providerType,
    accountId: pendingOrder.accountId,
    market: brokerAcknowledgedOrder.market,
    side: brokerAcknowledgedOrder.side,
    type: brokerAcknowledgedOrder.type,
    limitPrice: brokerAcknowledgedOrder.limitPrice,
    originalQuantity: brokerAcknowledgedOrder.originalQuantity,
    executedQuantity: brokerAcknowledgedOrder.executedQuantity,
    status: brokerAcknowledgedOrder.status,
    createdAt: brokerAcknowledgedOrder.createdAt,
    acknowledgedAt: brokerAcknowledgedOrder.acknowledgedAt,
    updatedAt: brokerAcknowledgedOrder.updatedAt,
    completedAt: brokerAcknowledgedOrder.completedAt,
  })
}

function validateRequiredExecutionCallbacks({ callbacks } = {}) {
  for (const [name, callback] of Object.entries(callbacks)) {
    if (typeof callback !== "function") {
      throw new TypeError(`${name} must be a function`)
    }
  }
}

function validateDurableSubmissionCallbacks({
  onDurableSubmissionIntent,
  onDurableSubmissionOutcome,
  requireDurableSubmission,
} = {}) {
  if (onDurableSubmissionIntent !== undefined && typeof onDurableSubmissionIntent !== "function") {
    throw new TypeError("onDurableSubmissionIntent must be a function")
  }
  if (onDurableSubmissionOutcome !== undefined && typeof onDurableSubmissionOutcome !== "function") {
    throw new TypeError("onDurableSubmissionOutcome must be a function")
  }
  if ((onDurableSubmissionIntent === undefined) !== (onDurableSubmissionOutcome === undefined)) {
    throw new TypeError("onDurableSubmissionIntent and onDurableSubmissionOutcome must be provided together")
  }
  if (typeof requireDurableSubmission !== "boolean") {
    throw new TypeError("requireDurableSubmission must be a boolean")
  }
  if (requireDurableSubmission &&
      (onDurableSubmissionIntent === undefined || onDurableSubmissionOutcome === undefined)) {
    throw new TypeError("Durable order submission requires both durable submission callbacks")
  }
}

function validateExecutionContextOptions({ options, callbacks, createClientOrderId } = {}) {
  const {
    onExecutionDiagnostic,
    onSubmissionRejection,
    onDurableSubmissionIntent,
    onDurableSubmissionOutcome,
    requireDurableSubmission = false,
  } = options
  if (onSubmissionRejection !== undefined && typeof onSubmissionRejection !== "function") {
    throw new TypeError("onSubmissionRejection must be a function")
  }
  if (onExecutionDiagnostic !== undefined && typeof onExecutionDiagnostic !== "function") {
    throw new TypeError("onExecutionDiagnostic must be a function")
  }
  if (typeof createClientOrderId !== "function") {
    throw new TypeError("makeExecuteStrategyDecision requires createClientOrderId to be a function")
  }
  validateRequiredExecutionCallbacks({ callbacks })
  validateDurableSubmissionCallbacks({
    onDurableSubmissionIntent,
    onDurableSubmissionOutcome,
    requireDurableSubmission,
  })
}

function createExecutionContext({ options } = {}) {
  const {
    broker,
    onExecutionDiagnostic,
    onPendingOrder,
    onAcknowledgedOrder,
    onSubmissionFailure,
    onDurableSubmissionIntent,
    onDurableSubmissionOutcome,
    onSubmissionRejection,
    onOrderValidationFailure = async () => {},
    canSubmit = () => true,
    onSubmissionDeferred = async () => {},
    createClientOrderId = () => randomUUID().replaceAll("-", ""),
  } = options
  if (typeof broker?.placeOrder !== "function") {
    throw new TypeError("makeExecuteStrategyDecision requires a broker placeOrder port")
  }
  validateExecutionContextOptions({
    options,
    createClientOrderId,
    callbacks: {
      onPendingOrder,
      onAcknowledgedOrder,
      onSubmissionFailure,
      onOrderValidationFailure,
      canSubmit,
      onSubmissionDeferred,
    },
  })
  const currentProcessClientOrderIds = new Set()
  const providerIdentity = resolveProviderIdentity({
    broker,
    onDurableSubmissionIntent,
  })
  return {
    broker,
    onExecutionDiagnostic,
    providerIdentity,
    onPendingOrder,
    onAcknowledgedOrder,
    onSubmissionFailure,
    onDurableSubmissionIntent,
    onDurableSubmissionOutcome,
    onSubmissionRejection,
    onOrderValidationFailure,
    onSubmissionDeferred,
    getSubmissionDeferral: createSubmissionDeferralResolver({ canSubmit }),
    isCurrentProcessClientOrderId: (clientOrderId) => currentProcessClientOrderIds.has(clientOrderId),
    markCurrentProcessClientOrderId: (clientOrderId) => currentProcessClientOrderIds.add(clientOrderId),
    nextClientOrderId: createClientOrderId,
  }
}

function createPendingOrderCandidate({ action, marketMetadata, clientOrderId, providerIdentity } = {}) {
  const orderIntent = {
    symbol: marketMetadata.market.symbol,
    side: action.side,
    type: action.type,
    quantity: action.quantity,
    price: action.price,
    clientOrderId,
  }
  const pendingOrder = createPendingCanonicalOrder({
    order: orderIntent,
    market: marketMetadata.market,
    ...providerIdentity,
    clientOrderId,
    supportedOrderTypes: marketMetadata.supportedOrderTypes,
  })
  const ownership = action.strategyId !== undefined ||
    action.positionId !== undefined ||
    action.purpose !== undefined ||
    action.cycleId !== undefined ||
    action.inventoryLotId !== undefined
    ? Object.freeze({
      strategyId: action.strategyId,
      positionId: action.positionId,
      purpose: action.purpose,
      cycleId: action.cycleId,
      ...(action.inventoryLotId === undefined
        ? {}
        : { inventoryLotId: action.inventoryLotId }),
    })
    : undefined
  return Object.freeze({
    orderIntent,
    pendingOrder,
    sellPlan: action.side === "SELL" ? action.plan : undefined,
    purpose: action.purpose ?? null,
    ...getOwnershipMetadata({ ownership }),
  })
}

async function notifyOrderValidationFailure({
  context,
  candidate,
  error,
  notifyValidationFailure,
} = {}) {
  if (!notifyValidationFailure) {
    return
  }
  await context.onOrderValidationFailure({
    order: candidate.pendingOrder,
    error,
    ...getOwnershipMetadata({ ownership: candidate.ownership }),
  })
}

async function validateDecision({ context, decision, marketMetadata, notifyValidationFailure = true } = {}) {
  try {
    if (!decision || typeof decision !== "object" || !Array.isArray(decision.actions)) {
      throw new TypeError("validateDecision requires a strategy decision with actions")
    }
    if (!marketMetadata?.market || !marketMetadata?.tradingRules) {
      throw new TypeError("validateDecision requires canonical market metadata and trading rules")
    }
    const validatedOrders = []
    for (const [index, action] of decision.actions.entries()) {
      const candidate = createPendingOrderCandidate({
        action,
        marketMetadata,
        clientOrderId: `preflight-${  index}`,
        providerIdentity: context.providerIdentity,
      })
      try {
        validateOrderAgainstTradingRules({
          order: candidate.pendingOrder,
          tradingRules: marketMetadata.tradingRules,
        })
      } catch (error) {
        await notifyOrderValidationFailure({
          context,
          candidate,
          error,
          notifyValidationFailure,
        })
        throw error
      }
      const deferral = context.getSubmissionDeferral({
        order: candidate.pendingOrder,
        purpose: candidate.purpose,
        ...getOwnershipMetadata({ ownership: candidate.ownership }),
      })
      if (deferral) {
        return toResult({
          data: {
            deferred: true,
            ...deferral,
            validatedOrders: [],
          },
        })
      }
      validatedOrders.push(candidate.pendingOrder)
    }
    return toResult({ data: { validatedOrders } })
  } catch (error) {
    return toResult({ error })
  }
}

async function createPendingOrderCandidates({ context, decision, marketMetadata } = {}) {
  return Promise.all(decision.actions.map(async (action) => {
    const candidate = createPendingOrderCandidate({
      action,
      marketMetadata,
      clientOrderId: action.clientOrderId ?? context.nextClientOrderId(),
      providerIdentity: context.providerIdentity,
    })
    try {
      validateOrderAgainstTradingRules({
        order: candidate.pendingOrder,
        tradingRules: marketMetadata.tradingRules,
      })
    } catch (error) {
      traceExecutionDiagnostic({
        context,
        stage: "order_validation.failed",
        order: candidate.pendingOrder,
        ownership: candidate.ownership,
        error: {
          name: error?.name,
          code: error?.code,
        },
      })
      await context.onOrderValidationFailure({
        order: candidate.pendingOrder,
        error,
        ...getOwnershipMetadata({ ownership: candidate.ownership }),
      })
      throw error
    }
    return candidate
  }))
}

function traceDurableSubmissionOutcome({
  context,
  stage,
  order,
  purpose,
  ownership,
  outcome,
  result,
  error,
} = {}) {
  traceExecutionDiagnostic({
    context,
    stage,
    order,
    purpose,
    ownership,
    outcome,
    ...(result === undefined ? {} : {
      ok: result?.ok === true,
      durable: result?.data?.durable === true,
    }),
    ...(error === undefined ? {} : {
      error: {
        name: error?.name,
        code: error?.code,
      },
    }),
  })
}

function resolveDurableSubmissionOutcomeResult({ result }) {
  if (result?.ok === true && result.data?.durable === true) {
    return result
  }
  return toResult({
    errors: result?.errors?.length
      ? result.errors
      : [new StrategyDecisionExecutionError({ code: STRATEGY_DECISION_EXECUTION_ERROR_CODES.DURABLE_SUBMISSION_OUTCOME_NOT_ACKNOWLEDGED, message: "Durable order-submission outcome was not acknowledged" })],
  })
}

async function persistDurableSubmissionOutcome({ context, order, outcome, purpose, ownership } = {}) {
  if (!context.onDurableSubmissionOutcome) {
    return toResult({ data: { skipped: true } })
  }
  try {
    traceDurableSubmissionOutcome({
      context,
      stage: "durable_outcome.request",
      order,
      purpose,
      ownership,
      outcome,
    })
    const result = await context.onDurableSubmissionOutcome({
      order,
      outcome,
      purpose,
      ...getOwnershipMetadata({ ownership }),
    })
    traceDurableSubmissionOutcome({
      context,
      stage: "durable_outcome.response",
      order,
      purpose,
      ownership,
      outcome,
      result,
    })
    return resolveDurableSubmissionOutcomeResult({ result })
  } catch (error) {
    traceDurableSubmissionOutcome({
      context,
      stage: "durable_outcome.error",
      order,
      purpose,
      ownership,
      outcome,
      error,
    })
    return toResult({ error })
  }
}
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
          : [new StrategyDecisionExecutionError({ code: STRATEGY_DECISION_EXECUTION_ERROR_CODES.DURABLE_SUBMISSION_INTENT_NOT_ACKNOWLEDGED, message: "Durable order-submission intent was not acknowledged" })],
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

async function deferAfterDurableSubmissionIntent({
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
      : [new StrategyDecisionExecutionError({ code: STRATEGY_DECISION_EXECUTION_ERROR_CODES.DURABLE_SUBMISSION_INTENT_NOT_ACKNOWLEDGED, message: "REASON: Durable order-submission intent was not acknowledged; broker placement was not attempted." })],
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

async function deferRegisteredSubmission({ context, candidate, errors, reason, explanation } = {}) {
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

async function deferUnregisteredSubmission({ context, candidate, deferral } = {}) {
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

function hasConflictingSubmissionOwnership({ candidate, registeredOwnership } = {}) {
  if (candidate === undefined || registeredOwnership === undefined) {
    return false
  }
  return ["strategyId", "positionId", "purpose", "cycleId"].some((field) =>
    candidate[field] !== undefined && candidate[field] !== registeredOwnership[field])
}

function createSubmissionCandidateWithRegisteredOwnership({ candidate, registeredOwnership } = {}) {
  if (registeredOwnership === undefined) {
    return candidate
  }
  return Object.freeze({
    ...candidate,
    purpose: candidate.purpose ?? registeredOwnership.purpose,
    ownership: registeredOwnership,
  })
}

async function handlePostRegistrationDeferral({ context, candidate } = {}) {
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
  context.markCurrentProcessClientOrderId(candidate.pendingOrder.clientOrderId)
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
    const error = new StrategyDecisionExecutionError({ code: STRATEGY_DECISION_EXECUTION_ERROR_CODES.PENDING_ORDER_OWNERSHIP_CONFLICT, message: "REASON: Pending order registration returned conflicting strategy ownership; broker placement was not attempted." })
    return deferRegisteredSubmission({
      context,
      candidate: submissionCandidate,
      errors: [error],
      reason: "SUBMISSION_OWNERSHIP_CONFLICT",
    })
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
  return persistPreparedSubmission({
    context,
    candidate: submissionCandidate,
  })
}

async function preparePendingSubmission({ context, candidate } = {}) {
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

function classifyBrokerSubmissionFailure({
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

async function handleBrokerPlacementException({ context, candidate, error } = {}) {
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

async function handleBrokerFailureResult({ context, candidate, brokerResult } = {}) {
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

async function handleMismatchedAcknowledgement({ context, candidate } = {}) {
  const { pendingOrder, purpose, ownership } = candidate
  const error = new StrategyDecisionExecutionError({ code: STRATEGY_DECISION_EXECUTION_ERROR_CODES.BROKER_ACKNOWLEDGEMENT_CLIENT_ORDER_ID_MISMATCH, message: "Broker acknowledgement clientOrderId does not match submitted order" })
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

async function handleBrokerAcknowledgement({ context, candidate, acknowledgedOrder: brokerAcknowledgedOrder } = {}) {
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

function getFinalSubmissionDeferral({ context, candidate }) {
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

function createBrokerPlacementResponseDiagnostic({ brokerResult }) {
  return {
    ok: brokerResult?.ok === true,
    brokerOrderId: brokerResult?.data?.brokerOrderId ?? null,
    clientOrderId: brokerResult?.data?.clientOrderId ?? null,
    status: brokerResult?.data?.status ?? null,
    errorCodes: brokerResult?.errors?.map((error) => error?.code ?? error?.name) ?? [],
  }
}

function traceBrokerPlacementResponse({
      context,
      candidate,
      brokerResult,
    }) {
  traceExecutionDiagnostic({
    context,
    stage: "place_order.response",
    order: candidate.pendingOrder,
    purpose: candidate.purpose,
    ownership: candidate.ownership,
    result: createBrokerPlacementResponseDiagnostic({ brokerResult }),
  })
}

function traceBrokerPlacementException({
      context,
      candidate,
      error,
    }) {
  traceExecutionDiagnostic({
    context,
    stage: "place_order.exception",
    order: candidate.pendingOrder,
    purpose: candidate.purpose,
    ownership: candidate.ownership,
    error: {
      name: error?.name,
      code: error?.code,
    },
  })
}

async function invokeBrokerOrder({ context, candidate }) {
  const { orderIntent } = candidate
  traceExecutionDiagnostic({
    context,
    stage: "place_order.request",
    order: candidate.pendingOrder,
    orderIntent,
    purpose: candidate.purpose,
    ownership: candidate.ownership,
  })
  try {
    const brokerResult = await context.broker.placeOrder({
      order: orderIntent,
    })
    traceBrokerPlacementResponse({
      context,
      candidate,
      brokerResult,
    })
    return { brokerResult }
  } catch (error) {
    traceBrokerPlacementException({
      context,
      candidate,
      error,
    })
    return { error }
  }
}

async function handleBrokerPlacementResult({ context, candidate, brokerResult }) {
  if (!brokerResult?.ok || !(brokerResult.data instanceof CanonicalOrder)) {
    traceExecutionDiagnostic({
      context,
      stage: "place_order.rejected_or_unconfirmed",
      order: candidate.pendingOrder,
      purpose: candidate.purpose,
      ownership: candidate.ownership,
      classification: classifyBrokerSubmissionFailure({
        pendingOrder: candidate.pendingOrder,
        brokerResult,
      }),
    })
    return handleBrokerFailureResult({
      context,
      candidate,
      brokerResult,
    })
  }
  const acknowledgedOrder = brokerResult.data
  traceExecutionDiagnostic({
    context,
    stage: "acknowledgement.received",
    order: acknowledgedOrder,
    purpose: candidate.purpose,
    ownership: candidate.ownership,
  })
  if (acknowledgedOrder.clientOrderId !== candidate.pendingOrder.clientOrderId) {
    traceExecutionDiagnostic({
      context,
      stage: "acknowledgement.identity_mismatch",
      order: candidate.pendingOrder,
      acknowledgedClientOrderId: acknowledgedOrder.clientOrderId,
      ownership: candidate.ownership,
    })
    return handleMismatchedAcknowledgement({
      context,
      candidate,
    })
  }
  return handleBrokerAcknowledgement({
    context,
    candidate,
    acknowledgedOrder,
  })
}

async function submitBrokerOrder({ context, candidate } = {}) {
  const gate = getFinalSubmissionDeferral({
    context,
    candidate,
  })
  if (gate.deferral) {
    traceExecutionDiagnostic({
      context,
      stage: "submission.deferred_before_broker",
      order: candidate.pendingOrder,
      purpose: candidate.purpose,
      ownership: candidate.ownership,
      reason: gate.deferral.reason,
      reasonCode: /^[A-Z0-9_]{1,80}$/.test(gate.deferral.reason)
        ? gate.deferral.reason
        : null,
      details: gate.deferral.details,
    })
    return deferAfterDurableSubmissionIntent({
      context,
      candidate,
      deferral: gate.deferral,
      error: gate.error,
    })
  }
  const placement = await invokeBrokerOrder({
    context,
    candidate,
  })
  if (placement.error) {
    return handleBrokerPlacementException({
      context,
      candidate,
      error: placement.error,
    })
  }
  return handleBrokerPlacementResult({
    context,
    candidate,
    brokerResult: placement.brokerResult,
  })
}

async function executePendingOrders({ context, pendingOrders } = {}) {
  const submittedOrders = []
  for (const candidate of pendingOrders) {
    const prepared = await preparePendingSubmission({
      context,
      candidate,
    })
    if (!prepared.ok) {return prepared}
    if (prepared.data?.deferred) {
      return toResult({
        data: {
          ...prepared.data,
          submittedOrders,
        },
      })
    }
    const submitted = await submitBrokerOrder({
      context,
      candidate: prepared.data?.candidate ?? candidate,
    })
    if (!submitted.ok) {return submitted}
    if (submitted.data?.rejected === true) {
      return toResult({
        data: {
          ...submitted.data,
          submittedOrders,
        },
      })
    }
    if (submitted.data?.deferred) {
      return toResult({
        data: {
          ...submitted.data,
          submittedOrders,
        },
      })
    }
    submittedOrders.push(submitted.data.order)
  }
  return toResult({ data: { submittedOrders } })
}

function traceStrategyDecisionExecutionError({
  context,
  decision,
  marketMetadata,
  error,
}) {
  traceExecutionDiagnostic({
    context,
    stage: "decision_execution.error",
    decision,
    marketMetadata,
    error,
  })
}

async function executeStrategyDecision({ context, decision, marketMetadata } = {}) {
  try {
    if (!decision || typeof decision !== "object" || !Array.isArray(decision.actions)) {
      throw new TypeError("executeStrategyDecision requires a strategy decision with actions")
    }
    if (!marketMetadata?.market || !marketMetadata?.tradingRules) {
      throw new TypeError("executeStrategyDecision requires canonical market metadata and trading rules")
    }
    const pendingOrders = await createPendingOrderCandidates({
      context,
      decision,
      marketMetadata,
    })
    return await executePendingOrders({
      context,
      pendingOrders,
    })
  } catch (error) {
    traceStrategyDecisionExecutionError({
      context,
      decision,
      marketMetadata,
      error,
    })
    return toResult({ error })
  }
}

/**
 * Validate a complete strategy decision before submitting any of its orders.
 * Register each PENDING canonical order before network I/O. Unknown outcomes
 * are reported to the caller and are never retried automatically. The readiness
 * gate may return a boolean for legacy callers or a structured deferral reason
 * and safe details for callers that need actionable diagnostics.
 */
export function makeExecuteStrategyDecision(options = {}) {
  const context = createExecutionContext({ options })
  const execute = async ({ decision, marketMetadata } = {}) =>
    executeStrategyDecision({
      context,
      decision,
      marketMetadata,
    })
  execute.isCurrentProcessClientOrderId = context.isCurrentProcessClientOrderId
  execute.validate = async ({ decision, marketMetadata, notifyValidationFailure = true } = {}) =>
    validateDecision({
      context,
      decision,
      marketMetadata,
      notifyValidationFailure,
    })
  return execute
}
