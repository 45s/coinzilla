import { toResult } from "@coinzilla/utils"
import { HARVESTER_EVENT_NAMES } from "../../../application/events/event-names.js"
import { mapOrderSubmittedData } from "../../../application/events/lifecycle-event-dtos.js"
import { publishLifecycleEvent } from "../../../application/events/publish-lifecycle-event.js"
import { createLprOrderTraceLogger } from "../application/logging/create-lpr-order-trace-logger.js"
import { StrategyId } from "../../../shared/domain/strategy-ids.js"
import {
  LEGACY_POSITION_REDUCER_TRANSITION_ERROR_CODES,
  LegacyPositionReducerTransitionError,
} from "../domain/transition-error.js"
import { makeExecuteStrategyDecision } from "../../../use-cases/execute-strategy-decision.js"
import { resolveLegacyPositionReducerSellPriceBounds } from "./resolve-sell-order-price-bounds.js"
import { createLegacyPositionReducerBrokerExecutionDiagnostic } from "./create-broker-execution-diagnostic.js"
import { createLegacyPositionReducerSubmissionRejectionHandler } from "./create-submission-rejection-handler.js"

function traceLprOrder({ logger, stage, ...details } = {}) {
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

function validateLegacyPositionReducerAction({ action } = {}) {
  if (!action || typeof action !== "object" || Array.isArray(action)) {
    throw new TypeError("Legacy Position Reducer submission requires one policy order action")
  }
  const expectedPurpose = action.side === "BUY" ? "RECOVERY_BUY" : "RECOVERY_SELL"
  if (!["BUY", "SELL"].includes(action.side) ||
      action.purpose !== expectedPurpose ||
      typeof action.positionId !== "string" || !action.positionId.trim() ||
      typeof action.cycleId !== "string" || !action.cycleId.trim()) {
    throw new TypeError("Legacy Position Reducer order action requires matching side, purpose, Position and cycle ownership")
  }
  if (action.strategyId !== undefined && action.strategyId !== StrategyId.LEGACY_POSITION_REDUCER) {
    throw new LegacyPositionReducerTransitionError({
      message: "Legacy Position Reducer cannot submit an order owned by another strategy",
      code: LEGACY_POSITION_REDUCER_TRANSITION_ERROR_CODES.SELL_SUBMISSION_OWNERSHIP_INVALID,
      symbol: action.symbol,
      stage: "RS_SELL_SUBMISSION_OWNERSHIP",
      operation: "validateLegacyPositionReducerAction",
      context: {
        ...(action.clientOrderId === undefined ? {} : { clientOrderId: action.clientOrderId }),
        strategyId: action.strategyId,
      },
    })
  }
  return Object.freeze({
    ...action,
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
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

function createUnresolvedSubmissionCallback({ onUnresolvedSubmission, logger } = {}) {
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

function createDurableSubmissionIntentCallbacks({ onDurableSubmissionIntent, logger } = {}) {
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
    throw new TypeError("Legacy Position Reducer SELL submission requires its original mixed-SELL allocation plan")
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

function createPendingOrderCallback({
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

function createSubmissionDeferredCallback({
  executionCallbacks,
  latchUnresolvedSubmission,
} = {}) {
  return async (input = {}) => {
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
    submissionError?.code === "DEFINITE_EXCHANGE_FILTER_REJECTED" &&
    submissionError?.outcomeUnknown !== true
}

function hasConfirmedLprSellRejectionCleanup({ outcome, input, callbackResult } = {}) {
  const cleanup = callbackResult?.data ?? callbackResult
  return isRecoverableLprSellFilterRejection(input) &&
    outcome === "REJECTED" &&
    cleanup?.removed === true &&
    cleanup?.released === true
}

function createSubmissionFailureCallback({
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
      ? callbackError ?? new Error("Definite LPR SELL rejection cleanup was not durably confirmed")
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

function validateSubmitterOptions({
  legacyPositionReducerAccountingWorkflow,
  onDurableSubmissionIntent,
  onDurableSubmissionOutcome,
  onUnresolvedSubmission,
  onOrderValidationFailure,
  canSubmit,
  onSellReserved,
  createClientOrderId,
} = {}) {
  if (createClientOrderId !== undefined && typeof createClientOrderId !== "function") {
    throw new TypeError("createClientOrderId must be a function when supplied")
  }
  if (onSellReserved !== undefined && typeof onSellReserved !== "function") {
    throw new TypeError("onSellReserved must be a function when supplied")
  }
  if (typeof legacyPositionReducerAccountingWorkflow?.getExecutionCallbacks !== "function") {
    throw new TypeError("legacyPositionReducerAccountingWorkflow must expose getExecutionCallbacks")
  }
  for (const [name, callback] of Object.entries({
    onDurableSubmissionIntent,
    onDurableSubmissionOutcome,
    onUnresolvedSubmission,
    onOrderValidationFailure,
    canSubmit,
  })) {
    if (typeof callback !== "function") {
      throw new TypeError(`${name} must be a function`)
    }
  }
}

function createAcknowledgedOrderCallback({
  executionCallbacks,
  eventPublisher,
} = {}) {
  return async ({
    order,
    ownership,
  } = {}) => {
    const result = await executionCallbacks.onAcknowledgedOrder({
      order,
      ownership,
    })
    publishLifecycleEvent({
      eventPublisher,
      eventName: HARVESTER_EVENT_NAMES.ORDER_SUBMITTED,
      dataResult: mapOrderSubmittedData({
        order,
        ownership,
      }),
    })
    return result
  }
}

function createLegacyPositionReducerExecutor({
  broker,
  eventPublisher,
  logger,
  diagnosticLogger = logger,
  legacyPositionReducerAccountingWorkflow,
  onDurableSubmissionIntent,
  onDurableSubmissionOutcome,
  onUnresolvedSubmission,
  onOrderValidationFailure,
  canSubmit,
  onSellReserved,
  createClientOrderId,
  debugLprSellOrder = true,
} = {}) {
  const executionCallbacks = legacyPositionReducerAccountingWorkflow.getExecutionCallbacks()
  const durableSubmissionIntent = createDurableSubmissionIntentCallbacks({
    onDurableSubmissionIntent,
    logger,
  })
  const latchUnresolvedSubmission = createUnresolvedSubmissionCallback({
    onUnresolvedSubmission,
    logger,
  })
  return makeExecuteStrategyDecision({
    broker,
    onExecutionDiagnostic: createLegacyPositionReducerBrokerExecutionDiagnostic({
      logger: diagnosticLogger,
      enabled: debugLprSellOrder === true,
    }),
    onSubmissionRejection: createLegacyPositionReducerSubmissionRejectionHandler(),
    ...executionCallbacks,
    onAcknowledgedOrder: createAcknowledgedOrderCallback({
      executionCallbacks,
      eventPublisher,
    }),
    onPendingOrder: createPendingOrderCallback({
      executionCallbacks,
      onSellReserved,
      persistBeforeSellReservation: durableSubmissionIntent.persistBeforeSellReservation,
      latchUnresolvedSubmission,
      logger,
    }),
    onSubmissionDeferred: createSubmissionDeferredCallback({
      executionCallbacks,
      latchUnresolvedSubmission,
    }),
    onSubmissionFailure: createSubmissionFailureCallback({
      executionCallbacks,
      onUnresolvedSubmission,
      logger,
    }),
    onDurableSubmissionIntent: durableSubmissionIntent.onDurableSubmissionIntent,
    onDurableSubmissionOutcome,
    onOrderValidationFailure,
    canSubmit,
    createClientOrderId,
  })
}

function createDefinedLegacyPositionReducerErrorContext({ clientOrderId, positionId, cycleId } = {}) {
  return Object.fromEntries([
    ["clientOrderId", clientOrderId],
    ["positionId", positionId],
    ["cycleId", cycleId],
  ].filter(([, value]) => value !== undefined))
}

function createSubmissionAction({ action, marketMetadata, onSellReserved }) {
  if (action?.side === "SELL" && typeof onSellReserved !== "function") {
    throw new LegacyPositionReducerTransitionError({
      message: "Legacy Position Reducer SELL requires a durable single-cycle reservation callback",
      code: LEGACY_POSITION_REDUCER_TRANSITION_ERROR_CODES.SELL_RESERVATION_ALLOCATOR_UNAVAILABLE,
      symbol: marketMetadata?.symbol,
      stage: "RS_SELL_CYCLE_RESERVATION",
      operation: "onSellReserved",
      context: createDefinedLegacyPositionReducerErrorContext({
        clientOrderId: action?.clientOrderId,
        positionId: action?.positionId,
        cycleId: action?.cycleId,
      }),
    })
  }
  return validateLegacyPositionReducerAction({ action })
}

async function executeSubmissionAction({ execute, action, marketMetadata }) {
  return execute({
    decision: { actions: [action] },
    marketMetadata,
  })
}

function isDefiniteRejectedSellResult({ result, action } = {}) {
  const [error] = result.errors ?? []
  return action?.side === "SELL" &&
    result.errors?.length === 1 &&
    error?.code === "DEFINITE_EXCHANGE_FILTER_REJECTED" &&
    error?.outcomeUnknown !== true
}

function resolveRejectedClientOrderId({ error, action }) {
  if (typeof error.context?.clientOrderId === "string") {
    return error.context.clientOrderId
  }
  return typeof action.clientOrderId === "string"
    ? action.clientOrderId
    : null
}

function logDefiniteRejectedSell({ error, action, marketMetadata, logger }) {
  logger?.warn?.({
    message: "Legacy Position Reducer SELL was definitely rejected by an exchange filter; its exact pending order and cycle reservation were released. A later eligible market evaluation may submit a fresh SELL.",
    symbol: marketMetadata?.market?.symbol ?? marketMetadata?.symbol,
    clientOrderId: resolveRejectedClientOrderId({
      error,
      action,
    }),
    side: action.side,
    price: action.price,
    quantity: action.quantity,
    positionId: action.positionId,
    cycleId: action.cycleId,
    reasonCode: error.code,
    errorMessage: error.message,
  })
}

function createHandledDefiniteRejectedSellResult({
  result,
  lifecycleDecision,
  action,
  marketMetadata,
  logger,
}) {
  if (result.data?.rejected !== true ||
      result.data?.reasonCode !== "DEFINITE_EXCHANGE_FILTER_REJECTED") {
    return undefined
  }
  const error = {
    code: result.data.reasonCode,
    message: result.data.errorMessage ?? "Binance rejected the SELL with a definite exchange filter failure",
    context: {
      clientOrderId: result.data.clientOrderId,
    },
  }
  logDefiniteRejectedSell({
    error,
    action,
    marketMetadata,
    logger,
  })
  return toResult({
    data: {
      ...result.data,
      submitted: false,
      rejected: true,
      decision: lifecycleDecision,
      submittedOrders: [],
    },
  })
}

function createDefiniteRejectedSellResult({
  result,
  lifecycleDecision,
  action,
  marketMetadata,
  logger,
}) {
  const [error] = result.errors ?? []
  if (!isDefiniteRejectedSellResult({
    result,
    action,
  })) {
    return undefined
  }
  const clientOrderId = error.context?.clientOrderId ?? action.clientOrderId
  logDefiniteRejectedSell({
    error,
    action: {
      ...action,
      clientOrderId,
    },
    marketMetadata,
    logger,
  })
  return toResult({
    data: {
      submitted: false,
      rejected: true,
      reasonCode: error.code,
      errorMessage: error.message,
      decision: lifecycleDecision,
      submittedOrders: [],
    },
  })
}

function createSubmissionHandlerResult({
  result,
  lifecycleDecision,
  action,
  marketMetadata,
  logger,
}) {
  if (result.ok) {
    const definiteRejectedResult = createHandledDefiniteRejectedSellResult({
      result,
      lifecycleDecision,
      action,
      marketMetadata,
      logger,
    })
    if (definiteRejectedResult) {
      return definiteRejectedResult
    }
    if (result.data?.deferred === true) {
      return toResult({
        data: {
          ...result.data,
          submitted: false,
          deferred: true,
          decision: lifecycleDecision,
          submittedOrders: [],
        },
      })
    }
    return toResult({
      data: {
        submitted: true,
        decision: lifecycleDecision,
        submittedOrders: result.data.submittedOrders,
      },
    })
  }
  return createDefiniteRejectedSellResult({
    result,
    lifecycleDecision,
    action,
    marketMetadata,
    logger,
  }) ?? result
}

function getSubmissionExecutionReason({ result } = {}) {
  const data = result?.data
  const error = result?.errors?.[0]
  return data?.explanation ?? data?.decision?.reason ??
    (error?.message ? `REASON: LPR submission failed: ${error.message}` : null)
}

function createSubmissionExecutionErrorDiagnostic({ result } = {}) {
  const error = result?.errors?.[0]
  if (!error) {
    return undefined
  }
  return {
    name: error.name,
    code: error.code,
  }
}

function createSubmissionExecutionDiagnostic({ result } = {}) {
  const data = result?.data
  return {
    ok: result?.ok === true,
    submittedOrders: Array.isArray(data?.submittedOrders) ? data.submittedOrders.length : 0,
    deferred: data?.deferred === true,
    reason: getSubmissionExecutionReason({ result }),
    explanation: getSubmissionExecutionReason({ result }),
    reasonCode: data?.reasonCode ?? result?.errors?.[0]?.code ?? null,
    error: createSubmissionExecutionErrorDiagnostic({ result }),
  }
}

function traceSubmissionExecutionResult({ logger, marketMetadata, action, result }) {
  traceLprOrder({
    logger,
    stage: "decision.execution_result",
    symbol: marketMetadata?.market?.symbol,
    action,
    ...createSubmissionExecutionDiagnostic({ result }),
  })
}

function traceSubmissionExecutionError({ logger, marketMetadata, action, error }) {
  traceLprOrder({
    logger,
    stage: "decision.execution_error",
    symbol: marketMetadata?.market?.symbol,
    action,
    error: {
      name: error?.name,
      code: error?.code,
    },
    explanation: `REASON: LPR submission execution failed because ${error?.message ?? "the execution error did not provide a message"}.`,
  })
}

async function executeLegacyPositionReducerSubmission({
  execute,
  onSellReserved,
  logger,
  action,
  marketMetadata,
  lifecycleDecision,
}) {
  const ownedAction = createSubmissionAction({
    action,
    marketMetadata,
    onSellReserved,
  })
  traceLprOrder({
    logger,
    stage: "decision.authorized_for_execution",
    symbol: marketMetadata?.market?.symbol,
    action: ownedAction,
  })
  const result = await executeSubmissionAction({
    execute,
    action: ownedAction,
    marketMetadata,
  })
  traceSubmissionExecutionResult({
    logger,
    marketMetadata,
    action: ownedAction,
    result,
  })
  return createSubmissionHandlerResult({
    result,
    lifecycleDecision,
    action: ownedAction,
    marketMetadata,
    logger,
  })
}

function getTracePriceIncrement({ marketMetadata }) {
  const constraints = marketMetadata?.tradingRules?.constraints
  if (!Array.isArray(constraints)) {
    return null
  }
  const constraint = constraints.find(({ type }) => type === "PRICE_INCREMENT")
  return constraint?.value?.amount ?? null
}

function hasDynamicPriceBand({ marketMetadata }) {
  const constraints = marketMetadata?.unvalidatedConstraints
  return Array.isArray(constraints) &&
    constraints.some(({ type }) => type === "DYNAMIC_PRICE_BAND")
}

function createDynamicPriceBoundsTrace({ marketMetadata, action, priceResolution }) {
  const metadata = marketMetadata ?? {}
  const orderAction = action ?? {}
  const resolution = priceResolution ?? {}
  return {
    stage: "dynamic_price_bounds.result",
    symbol: metadata.market?.symbol,
    side: orderAction.side ?? null,
    originalPrice: orderAction.price ?? null,
    profitabilityFloor: orderAction.plan?.price ?? null,
    priceIncrement: getTracePriceIncrement({ marketMetadata: metadata }),
    dynamicPriceConstraintPresent: hasDynamicPriceBand({ marketMetadata: metadata }),
    resolvedPrice: resolution.action?.price ?? null,
    bounds: resolution.bounds ?? null,
    status: resolution.status,
    reasonCode: resolution.reasonCode ?? null,
    explanation: resolution.explanation ?? null,
  }
}

async function resolveSubmissionAction({
  broker,
  marketMetadata,
  action,
  lifecycleDecision,
  logger,
}) {
  const priceResolution = await resolveLegacyPositionReducerSellPriceBounds({
    broker,
    marketMetadata,
    action,
  })
  traceLprOrder({
    logger,
    ...createDynamicPriceBoundsTrace({
      marketMetadata,
      action,
      priceResolution,
    }),
  })
  if (priceResolution.status !== "DEFERRED") {
    return {
      action: priceResolution.action ?? action,
    }
  }
  const profitabilityFloor = action?.plan?.price ?? null
  traceLprOrder({
    logger,
    stage: "sell_submission.deferred",
    symbol: marketMetadata?.market?.symbol,
    side: action?.side ?? "SELL",
    status: "DEFERRED",
    reasonCode: priceResolution.reasonCode,
    decision: "WAIT",
    reason: priceResolution.explanation,
    profitabilityFloor,
    price: profitabilityFloor,
    minPrice: priceResolution.bounds?.minPrice ?? null,
    maxPrice: priceResolution.bounds?.maxPrice ?? null,
  })
  return {
    deferredResult: toResult({
      data: {
        submitted: false,
        deferred: true,
        reasonCode: priceResolution.reasonCode,
        explanation: priceResolution.explanation,
        decision: lifecycleDecision,
        submittedOrders: [],
        priceBounds: priceResolution.bounds ?? null,
      },
    }),
  }
}

async function handleLegacyPositionReducerSubmission({
  execute,
  broker,
  onSellReserved,
  logger,
  input,
}) {
  const { lifecycleDecision, action, marketMetadata } = input
  traceLprOrder({
    logger,
    stage: "decision.received",
    symbol: marketMetadata?.market?.symbol,
    lifecycleDecision,
    action,
  })
  if (lifecycleDecision?.outcome !== "SUBMIT") {
    return toResult({
      data: {
        submitted: false,
        decision: lifecycleDecision,
      },
    })
  }
  const submissionAction = await resolveSubmissionAction({
    broker,
    marketMetadata,
    action,
    lifecycleDecision,
    logger,
  })
  if (submissionAction.deferredResult) {
    return submissionAction.deferredResult
  }
  try {
    return await executeLegacyPositionReducerSubmission({
      execute,
      onSellReserved,
      logger,
      action: submissionAction.action,
      marketMetadata,
      lifecycleDecision,
    })
  } catch (error) {
    traceSubmissionExecutionError({
      logger,
      marketMetadata,
      action,
      error,
    })
    return toResult({ error })
  }
}

function createLegacyPositionReducerSubmissionHandler({ execute, broker, onSellReserved, logger } = {}) {
  return async (input = {}) => handleLegacyPositionReducerSubmission({
    execute,
    broker,
    onSellReserved,
    logger,
    input,
  })
}

/**
 * Create the Legacy Position Reducer order-submission handler with durable intent and cycle-reservation gates.
 *
 * @param {object} options - Broker, ownership, durable-intent, reservation and STOP dependencies.
 * @returns {Function} Handler that validates and submits an authorized Legacy Position Reducer order action.
 */
export function createLegacyPositionReducerOrderSubmitter({
  broker,
  eventPublisher,
  logger,
  legacyPositionReducerAccountingWorkflow,
  onDurableSubmissionIntent,
  onDurableSubmissionOutcome,
  onUnresolvedSubmission,
  onOrderValidationFailure,
  canSubmit,
  onSellReserved,
  createClientOrderId,
  debugLprSellOrder = true,
  promoteLprSellOrderTraceToWarn = false,
} = {}) {
  validateSubmitterOptions({
    legacyPositionReducerAccountingWorkflow,
    onDurableSubmissionIntent,
    onDurableSubmissionOutcome,
    onUnresolvedSubmission,
    onOrderValidationFailure,
    canSubmit,
    onSellReserved,
    createClientOrderId,
  })
  const traceLogger = createLprOrderTraceLogger({
    logger,
    enabled: promoteLprSellOrderTraceToWarn === true,
  })
  const execute = createLegacyPositionReducerExecutor({
    broker,
    eventPublisher,
    logger: traceLogger,
    diagnosticLogger: traceLogger,
    legacyPositionReducerAccountingWorkflow,
    debugLprSellOrder,
    onDurableSubmissionIntent,
    onDurableSubmissionOutcome,
    onUnresolvedSubmission,
    onOrderValidationFailure,
    canSubmit,
    onSellReserved,
    createClientOrderId,
  })
  return createLegacyPositionReducerSubmissionHandler({
    execute,
    broker,
    onSellReserved,
    logger: traceLogger,
  })
}
