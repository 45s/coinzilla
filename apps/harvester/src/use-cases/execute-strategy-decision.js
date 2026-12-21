import { randomUUID } from "node:crypto"
import { CanonicalOrder } from "@coinzilla/entities"
import { BROKER_ERROR_CODES } from "@coinzilla/brokers"
import { toResult } from "@coinzilla/utils"
import { emitSafeOrderDiagnostic } from "../application/logging/emit-safe-order-diagnostic.js"
import { createPendingCanonicalOrder } from "../domain/orders/create-pending-canonical-order.js"
import { assertProviderIdentityMatches, hasProviderIdentity } from "../domain/orders/provider-provenance.js"
import { validateOrderAgainstTradingRules } from "../domain/orders/validate-order-against-trading-rules.js"

function traceLprOrder({ context, stage, ...details } = {}) {
  if (context.debugLprSellOrder === true &&
      details.ownership?.strategyId === "legacy-position-reducer") {
    emitSafeOrderDiagnostic({
      logger: context.logger,
      record: {
        strategyId: details.ownership?.strategyId ?? "legacy-position-reducer",
        ...details,
        message: `LPR_ORDER_TRACE broker.${stage}`,
      },
      level: "debug",
    })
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
    if (gate === false) {return { reason: "SUBMISSION_NOT_ALLOWED" }}
    if (!gate || typeof gate !== "object" || Array.isArray(gate) || typeof gate.allowed !== "boolean") {
      throw new TypeError("canSubmit must return a boolean or a structured { allowed, reason, details } result")
    }
    if (gate.allowed) {return null}
    if (typeof gate.reason !== "string" || !gate.reason.trim()) {
      throw new TypeError("A deferred submission gate must provide a non-empty reason")
    }
    return {
      reason: gate.reason.trim(),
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

function createExecutionContext({ options } = {}) {
  const {
    broker,
    logger,
    debugLprSellOrder = false,
    onPendingOrder,
    onAcknowledgedOrder,
    onSubmissionFailure,
    onDurableSubmissionIntent,
    onDurableSubmissionOutcome,
    requireDurableSubmission = false,
    onOrderValidationFailure = async () => {},
    canSubmit = () => true,
    onSubmissionDeferred = async () => {},
    createClientOrderId = () => randomUUID().replaceAll("-", ""),
  } = options
  if (typeof broker?.placeOrder !== "function") {
    throw new TypeError("makeExecuteStrategyDecision requires a broker placeOrder port")
  }
  if (typeof createClientOrderId !== "function") {
    throw new TypeError("makeExecuteStrategyDecision requires createClientOrderId to be a function")
  }
  validateRequiredExecutionCallbacks({
    callbacks: {
      onPendingOrder,
      onAcknowledgedOrder,
      onSubmissionFailure,
      onOrderValidationFailure,
      canSubmit,
      onSubmissionDeferred,
    },
  })
  validateDurableSubmissionCallbacks({
    onDurableSubmissionIntent,
    onDurableSubmissionOutcome,
    requireDurableSubmission,
  })
  const currentProcessClientOrderIds = new Set()
  const providerIdentity = resolveProviderIdentity({
    broker,
    onDurableSubmissionIntent,
  })
  return {
    broker,
    logger,
    debugLprSellOrder,
    providerIdentity,
    onPendingOrder,
    onAcknowledgedOrder,
    onSubmissionFailure,
    onDurableSubmissionIntent,
    onDurableSubmissionOutcome,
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
      traceLprOrder({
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
  traceLprOrder({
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
      : [new Error("Durable order-submission outcome was not acknowledged")],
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
    traceLprOrder({ context,
       stage: "durable_intent.request",
       order: pendingOrder,
       purpose,
       ownership })
    const result = await context.onDurableSubmissionIntent({
      order: pendingOrder,
      purpose,
      ...getOwnershipMetadata({ ownership }),
    })
    traceLprOrder({ context,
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
          : [new Error("Durable order-submission intent was not acknowledged")],
      })
    }
    return result
  } catch (error) {
    traceLprOrder({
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

async function deferAfterDurableSubmissionIntent({
  context,
  candidate,
  deferral,
  error,
} = {}) {
  const { pendingOrder, purpose, ownership } = candidate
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
    ...deferral,
  })
  return error ? toResult({ error }) : toResult({
    data: {
      deferred: true,
      ...deferral,
    },
  })
}

async function deferRegisteredSubmission({ context, candidate, errors, reason } = {}) {
  const { pendingOrder: order, purpose, ownership } = candidate
  try {
    await context.onSubmissionDeferred({
      order,
      purpose,
      ...getOwnershipMetadata({ ownership }),
      registered: true,
      reason: reason ?? "ORDER_INTENT_NOT_DURABLE",
      errors,
      error: errors?.[0],
    })
    return toResult({
      errors: errors?.length
        ? errors
        : [new Error("Durable order-submission intent was not acknowledged")],
    })
  } catch (error) {
    return toResult({
      errors: [...(errors ?? []), error],
    })
  }
}

async function deferUnregisteredSubmission({ context, candidate, deferral } = {}) {
  const { pendingOrder: order, purpose, ownership } = candidate
  await context.onSubmissionDeferred({
    order,
    purpose,
    ...getOwnershipMetadata({ ownership }),
    registered: false,
    ...deferral,
  })
  return toResult({
    data: {
      deferred: true,
      ...deferral,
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
  await context.onSubmissionDeferred({
    order: candidate.pendingOrder,
    purpose: candidate.purpose,
    ...getOwnershipMetadata({
      ownership: candidate.ownership,
    }),
    registered: true,
    ...postRegistration.deferral,
  })
  return toResult({
    data: {
      deferred: true,
      ...postRegistration.deferral,
    },
  })
}

async function persistPreparedSubmission({ context, candidate } = {}) {
  if (context.onDurableSubmissionIntent) {
    const durableIntent = await persistDurableSubmissionIntent({
      context,
      candidate,
    })
    if (!durableIntent.ok) {
      return deferRegisteredSubmission({
        context,
        candidate,
        errors: durableIntent.errors,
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
  traceLprOrder({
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
    traceLprOrder({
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
  traceLprOrder({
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
    const error = new TypeError("Pending order registration returned conflicting strategy ownership")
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
    traceLprOrder({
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
  traceLprOrder({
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
    traceLprOrder({
      context,
      stage: "submission.deferred_before_registration",
      order: candidate.pendingOrder,
      ownership: candidate.ownership,
      reason: initialDeferral.reason,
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
    error?.code === BROKER_ERROR_CODES.DEFINITE_EXCHANGE_FILTER_REJECTED ||
    (
      pendingOrder.type === "LIMIT_MAKER" &&
      error?.code === BROKER_ERROR_CODES.POST_ONLY_WOULD_TAKE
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

function findDefiniteFilterRejection({ errors, outcome } = {}) {
  if (outcome !== "REJECTED") {
    return undefined
  }
  return errors.find((error) =>
    error?.code === BROKER_ERROR_CODES.DEFINITE_EXCHANGE_FILTER_REJECTED &&
    error?.outcomeUnknown !== true)
}

function hasConfirmedLprSellRejectionCleanup({ order, cleanup } = {}) {
  const result = cleanup?.data ?? cleanup
  return order?.side === "SELL" &&
    result?.removed === true &&
    result?.released === true
}

function createHandledLprFilterRejectionResult({
  definiteFilterRejection,
  pendingOrder,
  failureHandlingResult,
} = {}) {
  if (!definiteFilterRejection || !hasConfirmedLprSellRejectionCleanup({
    order: pendingOrder,
    cleanup: failureHandlingResult,
  })) {
    return undefined
  }
  return toResult({
    data: {
      submitted: false,
      rejected: true,
      reasonCode: BROKER_ERROR_CODES.DEFINITE_EXCHANGE_FILTER_REJECTED,
      errorMessage: definiteFilterRejection.message,
      clientOrderId: pendingOrder.clientOrderId,
    },
  })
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
  const definiteFilterRejection = findDefiniteFilterRejection({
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
  const handledRejection = createHandledLprFilterRejectionResult({
    definiteFilterRejection,
    pendingOrder,
    failureHandlingResult,
  })
  return handledRejection ?? toResult({ errors })
}

async function handleMismatchedAcknowledgement({ context, candidate } = {}) {
  const { pendingOrder, purpose, ownership } = candidate
  const error = new Error("Broker acknowledgement clientOrderId does not match submitted order")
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
  traceLprOrder({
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
  traceLprOrder({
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
  traceLprOrder({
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
    traceLprOrder({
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
  traceLprOrder({
    context,
    stage: "acknowledgement.received",
    order: acknowledgedOrder,
    purpose: candidate.purpose,
    ownership: candidate.ownership,
  })
  if (acknowledgedOrder.clientOrderId !== candidate.pendingOrder.clientOrderId) {
    traceLprOrder({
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
    traceLprOrder({
      context,
      stage: "submission.deferred_before_broker",
      order: candidate.pendingOrder,
      purpose: candidate.purpose,
      ownership: candidate.ownership,
      reason: gate.deferral.reason,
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

function findLegacyPositionReducerSellAction({ decision }) {
  return decision?.actions?.find((action) =>
    action?.strategyId === "legacy-position-reducer" && action?.side === "SELL")
}

function traceStrategyDecisionExecutionError({
      context,
      decision,
      marketMetadata,
      error,
    }) {
  if (context.debugLprSellOrder !== true) {
    return
  }
  const lprAction = findLegacyPositionReducerSellAction({ decision })
  if (!lprAction) {
    return
  }
  emitSafeOrderDiagnostic({
    logger: context.logger,
    record: {
      message: "LPR_ORDER_TRACE broker.decision_execution.error",
      symbol: marketMetadata?.market?.symbol,
      action: lprAction,
      error: {
        name: error?.name,
        code: error?.code,
      },
    },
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
