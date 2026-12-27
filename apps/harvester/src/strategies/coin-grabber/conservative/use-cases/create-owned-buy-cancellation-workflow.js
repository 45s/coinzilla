import { CanonicalOrder, Fill } from "@coinzilla/entities"
import { addDecimal, compareDecimal, toResult } from "@coinzilla/utils"
import { HARVESTER_EVENT_NAMES, HARVESTER_EVENT_SOURCE } from "../../../../application/events/event-names.js"
import {
  mapOrderCancellationRequestedData,
  mapStrategyPausedData,
} from "../../../../application/events/lifecycle-event-dtos.js"
import { getConservativeOwnedActiveOrders } from "./create-strategy-safety-pause-workflow.js"
import { logOrderLifecycle } from "../../../../application/logging/order-lifecycle-log.js"
import { StrategyId } from "../../../../shared/domain/strategy-ids.js"
import {
  CONSERVATIVE_DURABLE_INTENT_ERROR_CODES,
  ConservativeDurableIntentPublicationError,
  createConservativeDurableIntentPublicationError,
} from "./durable-intent-publication-error.js"

function createCancellationBoundaryContext({
  operation,
  order,
  reason,
  state,
  eventName,
} = {}) {
  const symbol = order?.market?.symbol
  const ownership = state?.registry?.getOwnership?.({
    clientOrderId: order?.clientOrderId,
    brokerOrderId: order?.brokerOrderId,
  })
  const context = {
    component: "ConservativeOrderCancellationWorkflow",
    operation,
  }
  if (eventName !== undefined) {
    context.eventName = eventName
  }
  if (symbol !== undefined) {
    context.symbol = symbol
  }
  if (order?.side !== undefined) {
    context.side = order.side
  }
  if (order?.clientOrderId !== undefined) {
    context.clientOrderId = order.clientOrderId
  }
  if (order?.brokerOrderId !== undefined) {
    context.brokerOrderId = order.brokerOrderId
  }
  if (ownership?.strategyId !== undefined) {
    context.strategyId = ownership.strategyId
  }
  if (reason !== undefined) {
    context.intentReason = reason
  }
  return context
}

function createCancellationBoundaryError({
  code,
  operation,
  order,
  reason,
  reasonSuffix,
  cause,
  explanation,
  state,
  eventName,
} = {}) {
  return createConservativeDurableIntentPublicationError({
    code,
    message: explanation,
    explanation,
    reasonCode: `${getBuyCancellationReasonPrefix({ reason })}_${reasonSuffix}`,
    context: createCancellationBoundaryContext({
      operation,
      order,
      reason,
      state,
      eventName,
    }),
    ...(cause === undefined ? {} : { cause }),
  })
}

function reportCancellationBoundaryFailure({ logger, error } = {}) {
  if (!error) {
    return
  }
  try {
    logger?.error?.({
      message: error.message,
      component: "ConservativeOrderCancellationWorkflow",
      operation: error.context?.operation ?? "cancel-order",
      eventName: error.context?.eventName ?? null,
      ...error.context,
      code: error.code,
      reasonCode: error.reasonCode ?? null,
      reason: error.explanation ?? `REASON: ${error.message}`,
      error,
      ...(error.cause === undefined ? {} : { cause: error.cause }),
    })
  } catch {
    // Diagnostics must never change the cancellation safety result.
  }
}

async function persistCancellationIntent({ callback, order, reason, logger, state }) {
  if (!callback) {
    return undefined
  }
  let intentResult
  try {
    intentResult = await callback({
      order,
      reason,
    })
  } catch (cause) {
    const error = createCancellationBoundaryError({
      code: CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.OPERATIONAL_STATE_INTENT_PERSISTENCE_FAILED,
      operation: "persist-operational-state-cancellation-intent",
      order,
      reason,
      reasonSuffix: "BUY_CANCEL_INTENT_NOT_DURABLE",
      eventName: HARVESTER_EVENT_NAMES.ORDER_CANCELLATION_REQUESTED,
      state,
      cause,
      explanation: `REASON: Operational State threw while persisting the cancellation intent for ${order.market.symbol}; broker cancellation was not attempted.`,
    })
    reportCancellationBoundaryFailure({ logger,
error })
    return createPauseBoundaryNotSentResult(error)
  }
  if (intentResult?.ok !== true || intentResult.data?.durable !== true) {
    const error = createCancellationBoundaryError({
      code: CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.OPERATIONAL_STATE_INTENT_NOT_DURABLE,
      operation: "persist-operational-state-cancellation-intent",
      order,
      reason,
      reasonSuffix: "BUY_CANCEL_INTENT_NOT_DURABLE",
      eventName: HARVESTER_EVENT_NAMES.ORDER_CANCELLATION_REQUESTED,
      state,
      cause: intentResult?.errors?.[0],
      explanation: `REASON: Operational State did not acknowledge durable cancellation intent for ${order.market.symbol}; broker cancellation was not attempted.`,
    })
    reportCancellationBoundaryFailure({ logger,
error })
    return createPauseBoundaryNotSentResult(error)
  }
  return undefined
}

async function persistCancellationOutcome({
  callback,
  order,
  canceledOrder,
  reason,
  outcome,
  logger,
  state,
}) {
  if (!callback) {
    return undefined
  }
  let result
  try {
    result = await callback({
      order,
      canceledOrder,
      reason,
      outcome,
    })
  } catch (cause) {
    const error = createCancellationBoundaryError({
      code: CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.OPERATIONAL_STATE_OUTCOME_PERSISTENCE_FAILED,
      operation: "persist-operational-state-cancellation-outcome",
      order,
      reason,
      reasonSuffix: "BUY_CANCEL_OUTCOME_NOT_DURABLE",
      state,
      cause,
      explanation: `REASON: Operational State threw while persisting the ${outcome} cancellation outcome for ${order.market.symbol}; the cancellation result remains unknown.`,
    })
    reportCancellationBoundaryFailure({ logger,
error })
    return {
      ok: false,
      cancellationOutcome: "OUTCOME_UNKNOWN",
      errors: [error],
    }
  }
  if (result?.ok === true && result.data?.durable === true) {
    return undefined
  }
  const error = createCancellationBoundaryError({
    code: CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.OPERATIONAL_STATE_OUTCOME_NOT_DURABLE,
    operation: "persist-operational-state-cancellation-outcome",
    order,
    reason,
    reasonSuffix: "BUY_CANCEL_OUTCOME_NOT_DURABLE",
    state,
    cause: result?.errors?.[0],
    explanation: `REASON: Operational State did not acknowledge the ${outcome} cancellation outcome for ${order.market.symbol}; the cancellation result remains unknown.`,
  })
  reportCancellationBoundaryFailure({ logger,
error })
  return {
    ok: false,
    cancellationOutcome: "OUTCOME_UNKNOWN",
    errors: [error],
  }
}

function classifyCancellationResponse({
    cancelResult,
    order,
  }) {
  let outcome
  let canceledOrder
  if (cancelResult?.ok === true && cancelResult.data instanceof CanonicalOrder) {
    canceledOrder = cancelResult.data
    const identityMatches = canceledOrder.clientOrderId === order.clientOrderId &&
      canceledOrder.brokerOrderId === order.brokerOrderId &&
      canceledOrder.market.id === order.market.id &&
      canceledOrder.side === order.side
    if (!identityMatches) {
      outcome = "UNKNOWN"
      canceledOrder = undefined
    } else if (["CANCELED", "FILLED", "REJECTED", "EXPIRED"].includes(canceledOrder.status)) {
      outcome = canceledOrder.status
    } else if (["OPEN", "PARTIALLY_FILLED"].includes(canceledOrder.status)) {
      outcome = "NOT_CANCELED"
    } else {
      outcome = "UNCONFIRMED"
      canceledOrder = undefined
    }
  } else if (cancelResult?.cancellationOutcome === "NOT_SENT") {
    outcome = "NOT_SENT"
  } else if (cancelResult?.cancellationOutcome === "OUTCOME_UNKNOWN") {
    outcome = "OUTCOME_UNKNOWN"
  } else {
    outcome = "UNCONFIRMED"
  }
  return {
    outcome,
    canceledOrder,
  }
}

async function handleCancellationRpcException({ error, callback, order, reason, logger, state }) {
  const brokerError = createCancellationBoundaryError({
    code: CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.BROKER_CANCELLATION_FAILED,
    operation: "cancel-owned-buy-order",
    order,
    reason,
    reasonSuffix: "BUY_CANCELLATION_UNCONFIRMED",
    state,
    cause: error,
    explanation: `REASON: The broker cancellation request failed for ${order.market.symbol}; exchange outcome is unknown and authoritative reconciliation is required.`,
  })
  reportCancellationBoundaryFailure({ logger,
error: brokerError })
  const recorded = await persistCancellationOutcome({
    callback,
    order,
    reason,
    outcome: "OUTCOME_UNKNOWN",
    logger,
    state,
  })
  return recorded ?? {
    ok: false,
    cancellationOutcome: "OUTCOME_UNKNOWN",
    errors: [brokerError],
  }
}

async function persistCancellationClassification({
  callback,
  order,
  reason,
  cancelResult,
  logger,
  state,
}) {
  if (callback) {
    const classification = classifyCancellationResponse({
      cancelResult,
      order,
    })
    const outcomeFailure = await persistCancellationOutcome({
      callback,
      order,
      canceledOrder: classification.canceledOrder,
      reason,
      outcome: classification.outcome,
      logger,
      state,
    })
    if (outcomeFailure) {
      return outcomeFailure
    }
    if (["UNKNOWN", "UNCONFIRMED"].includes(classification.outcome)) {
      const error = createCancellationBoundaryError({
        code: CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.BROKER_CANCELLATION_OUTCOME_UNCONFIRMED,
        operation: "classify-broker-cancellation-outcome",
        order,
        reason,
        reasonSuffix: "BUY_CANCELLATION_UNCONFIRMED",
        state,
        cause: cancelResult?.errors?.[0],
        explanation: `REASON: The broker cancellation response did not confirm the owned order identity and terminal state for ${order.market.symbol}; authoritative reconciliation is required.`,
      })
      reportCancellationBoundaryFailure({ logger,
error })
      return {
        ok: false,
        cancellationOutcome: "OUTCOME_UNKNOWN",
        errors: [error],
      }
    }
  }
  return cancelResult
}

function createPauseBoundaryNotSentResult(errors) {
  const failures = Array.isArray(errors) ? errors : [errors]
  const error = failures[0]
  return {
    ok: false,
    cancellationOutcome: "NOT_SENT",
    errors: failures,
    ...(error?.reasonCode === undefined ? {} : {
      pauseReason: error.reasonCode,
      reasonCode: error.reasonCode,
    }),
    ...(error?.explanation === undefined ? {} : { explanation: error.explanation }),
  }
}

function requiresStrategySafetyPauseBoundary({ state, symbol, reason }) {
  return reason === "STRATEGY_SAFETY_PAUSE" ||
    state.strategySafetyPauseCancellationInProgress.has(symbol) ||
    state.strategySafetyPauseStatuses.get(symbol)?.status === "CANCELLING"
}

function createSafetyPauseBoundaryFailure({
  code,
  operation,
  order,
  reason,
  reasonSuffix,
  eventName,
  state,
  logger,
  cause,
  explanation,
}) {
  const error = createCancellationBoundaryError({
    code,
    operation,
    order,
    reason,
    reasonSuffix,
    eventName,
    state,
    cause,
    explanation,
  })
  reportCancellationBoundaryFailure({ logger,
error })
  return createPauseBoundaryNotSentResult(error)
}

function mapStrategySafetyPauseEvent({ state, order, reason, logger }) {
  const dataResult = mapStrategyPausedData({
    symbol: order.market.symbol,
    reason: state.strategySafetyPauseStatuses.get(order.market.symbol)?.reason,
  })
  if (dataResult.ok) {
    return dataResult
  }
  return createSafetyPauseBoundaryFailure({
    code: CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.SAFETY_PAUSE_EVENT_INVALID,
    operation: "map-strategy-safety-pause-event",
    order,
    reason,
    reasonSuffix: "BUY_CANCEL_SAFETY_PAUSE_EVENT_NOT_PUBLISHED",
    eventName: HARVESTER_EVENT_NAMES.STRATEGY_PAUSED,
    state,
    logger,
    cause: dataResult.errors?.[0],
    explanation: `REASON: The strategy safety-pause event could not be mapped for ${order.market.symbol}; BUY cancellation was not sent.`,
  })
}

async function publishStrategyPauseEvent({ eventPublisher, data, order, reason, state, logger }) {
  const { symbol } = order.market
  try {
    const publication = await eventPublisher.publish({
      name: HARVESTER_EVENT_NAMES.STRATEGY_PAUSED,
      source: HARVESTER_EVENT_SOURCE,
      data,
    })
    if (publication?.ok !== true) {
      return createSafetyPauseBoundaryFailure({
        code: CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.SAFETY_PAUSE_EVENT_NOT_ACKNOWLEDGED,
        operation: "publish-strategy-safety-pause-event",
        order,
        reason,
        reasonSuffix: "BUY_CANCEL_SAFETY_PAUSE_EVENT_NOT_PUBLISHED",
        eventName: HARVESTER_EVENT_NAMES.STRATEGY_PAUSED,
        state,
        logger,
        cause: publication?.errors?.[0],
        explanation: `REASON: The strategy safety-pause event was not acknowledged for ${symbol}; BUY cancellation was not sent.`,
      })
    }
    const status = state.strategySafetyPauseStatuses.get(symbol)
    state.strategySafetyPauseStatuses.set(symbol, Object.freeze({
      ...status,
      pauseEventPublished: true,
    }))
    return undefined
  } catch (cause) {
    return createSafetyPauseBoundaryFailure({
      code: CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.SAFETY_PAUSE_EVENT_PUBLICATION_FAILED,
      operation: "publish-strategy-safety-pause-event",
      order,
      reason,
      reasonSuffix: "BUY_CANCEL_SAFETY_PAUSE_EVENT_NOT_PUBLISHED",
      eventName: HARVESTER_EVENT_NAMES.STRATEGY_PAUSED,
      state,
      logger,
      cause,
      explanation: `REASON: The strategy safety-pause event publisher threw for ${symbol}; BUY cancellation was not sent.`,
    })
  }
}

async function publishStrategySafetyPauseEvent({ state, eventPublisher, order, reason, logger }) {
  const { symbol } = order.market
  if (typeof eventPublisher?.publish !== "function") {
    return createSafetyPauseBoundaryFailure({
      code: CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.SAFETY_PAUSE_EVENT_PUBLISHER_UNAVAILABLE,
      operation: "publish-strategy-safety-pause-event",
      order,
      reason,
      reasonSuffix: "BUY_CANCEL_SAFETY_PAUSE_EVENT_NOT_PUBLISHED",
      eventName: HARVESTER_EVENT_NAMES.STRATEGY_PAUSED,
      state,
      logger,
      explanation: `REASON: The strategy safety-pause event publisher is unavailable for ${symbol}; BUY cancellation was not sent.`,
    })
  }
  const dataResult = mapStrategySafetyPauseEvent({ state,
order,
reason,
logger })
  if (dataResult?.ok === false) {
    return dataResult
  }
  return publishStrategyPauseEvent({
    eventPublisher,
    data: dataResult.data,
    order,
    reason,
    state,
    logger,
  })
}

async function ensureStrategySafetyPauseAtBrokerBoundary({
  state,
  eventPublisher,
  order,
  reason,
  logger,
}) {
  const { symbol } = order.market
  const status = state.strategySafetyPauseStatuses.get(symbol)
  // Explicit safety-pause cancellations and durable CANCELLING status both
  // require the pause boundary, even if the in-memory marker has unwound.
  if (!requiresStrategySafetyPauseBoundary({
    state,
    symbol,
    reason,
  })) {
    return undefined
  }
  state.paused.add(symbol)
  state.durablePausedMarkets.add(symbol)
  if (status?.pauseFactPersisted !== true) {
    return createSafetyPauseBoundaryFailure({
      code: CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.SAFETY_PAUSE_FACT_NOT_DURABLE,
      operation: "verify-strategy-safety-pause-fact",
      order,
      reason,
      reasonSuffix: "BUY_CANCEL_SAFETY_PAUSE_NOT_DURABLE",
      eventName: HARVESTER_EVENT_NAMES.STRATEGY_PAUSED,
      state,
      logger,
      explanation: `REASON: The durable strategy safety-pause fact is not committed for ${symbol}; BUY cancellation was not sent.`,
    })
  }
  if (status.pauseEventPublished === true) {
    return undefined
  }
  return publishStrategySafetyPauseEvent({
    state,
    eventPublisher,
    order,
    reason,
    logger,
  })
}

async function executeBrokerCancellation({ broker, callback, order, reason, logger, state }) {
  logOrderLifecycle({
    logger,
    order,
    ownership: state?.registry?.getOwnership?.({ clientOrderId: order.clientOrderId }),
    status: "CANCEL_REQUESTED",
  })
  try {
    const cancelResult = await broker.cancelOrder({ order })
    return persistCancellationClassification({
      callback,
      order,
      reason,
      cancelResult,
      logger,
      state,
    })
  } catch (error) {
    return handleCancellationRpcException({
      error,
      callback,
      order,
      reason,
      logger,
      state,
    })
  }
}

async function cancelOrderWithOperationalStateTransition({ dependencies, order, reason }) {
  const {
    broker,
    onOperationalStateCancellationIntent,
    onOperationalStateCancellationOutcome,
    logger,
    state,
  } = dependencies
  const intentFailure = await persistCancellationIntent({
    callback: onOperationalStateCancellationIntent,
    order,
    reason,
    logger,
    state,
  })
  if (intentFailure) {
    return intentFailure
  }
  const pauseGate = await ensureStrategySafetyPauseAtBrokerBoundary({
    state,
    eventPublisher: dependencies.eventPublisher,
    order,
    reason,
    logger,
  })
  if (pauseGate) {
    const recordedOutcome = await persistCancellationOutcome({
      callback: onOperationalStateCancellationOutcome,
      order,
      reason,
      outcome: "NOT_SENT",
      logger,
      state,
    })
    return recordedOutcome ?? pauseGate
  }
  return executeBrokerCancellation({
    broker,
    callback: onOperationalStateCancellationOutcome,
    order,
    reason,
    logger,
    state,
  })
}


function matchesOwnedBuyExecutionIdentity({
      fill,
      order,
    }) {
  return fill instanceof Fill &&
    fill.market.id === order.market.id &&
    fill.side === "BUY" &&
    fill.brokerOrderId === order.brokerOrderId &&
    (fill.clientOrderId === undefined || fill.clientOrderId === order.clientOrderId)
}

function getBuyCancellationReasonPrefix({ reason }) {
  if (reason === "STRATEGY_SAFETY_PAUSE") {
    return "STRATEGY_SAFETY_PAUSE"
  }
  if (reason === "PROCESS_SHUTDOWN") {
    return "SHUTDOWN"
  }
  if (reason === "HIGH_VOLATILITY_PROTECTION") {
    return "VOLATILITY_PROTECTION"
  }
  if (reason === "OPERATOR_BUY_PAUSE") {
    return "OPERATOR_BUY_PAUSE"
  }
  if (reason === "AGGRESSIVE_STOP") {
    return "AGGRESSIVE_STOP"
  }
  return "ACCOUNT_INTEGRITY_HALT"
}

const RECONCILIATION_REQUIRED_BUY_STATUSES = new Set([
  "UNKNOWN",
  "SUBMISSION_UNKNOWN",
  "PENDING",
  "PENDING_SUBMISSION",
  "CANCEL_PENDING",
  "CANCEL_UNKNOWN",
])

const CANCELLABLE_BUY_STATUSES = new Set([
  "OPEN",
  "NEW",
  "PARTIALLY_FILLED",
  "PARTIAL",
])

function getUnknownOwnedBuyOrders({ state, symbol, strategyId } = {}) {
  return (state.registry.orders ?? []).filter((order) => {
    const ownership = state.registry.getOwnership({
      clientOrderId: order.clientOrderId,
      brokerOrderId: order.brokerOrderId,
    })
    return order.side === "BUY" &&
      RECONCILIATION_REQUIRED_BUY_STATUSES.has(order.status) &&
      (strategyId === undefined || ownership?.strategyId === strategyId) &&
      (symbol === undefined || order.market?.symbol === symbol)
  })
}

function getActiveBuyOrdersToCancel({ state, onlySymbol, strategyId }) {
  const activeOrders = strategyId
    ? state.registry.getActiveOrders().filter((order) => {
      const ownership = state.registry.getOwnership({
        clientOrderId: order.clientOrderId,
        brokerOrderId: order.brokerOrderId,
      })
      return ownership?.strategyId === strategyId &&
        (onlySymbol === undefined || order.market?.symbol === onlySymbol)
    })
    : getConservativeOwnedActiveOrders({
      state,
      symbol: onlySymbol,
    })
  return activeOrders.filter((order) =>
    order.side === "BUY" &&
    CANCELLABLE_BUY_STATUSES.has(order.status))
}

function createBuyCancellationFailure({ error, errors, pauseReason, explanation }) {
  const reason = explanation ?? error?.explanation ??
    `REASON: BUY cancellation was blocked because its required pre-broker safety step failed: ${error?.message ?? "failure detail unavailable"}`
  return {
    ...toResult({
      errors: errors ?? [error],
    }),
    ...(pauseReason === undefined ? {} : {
      pauseReason,
      reasonCode: pauseReason,
    }),
    explanation: reason,
  }
}

function createDurableIntentFailure({ intent, order, reason, reasonCode }) {
  const { market: { symbol } } = order
  const underlyingError = intent.errors?.[0]
  const explanation = underlyingError?.explanation ??
    `REASON: The durable cancellation intent for ${symbol} was not acknowledged; broker cancellation was not attempted.`
  const error = underlyingError instanceof ConservativeDurableIntentPublicationError
    ? underlyingError
    : createConservativeDurableIntentPublicationError({
      code: underlyingError
        ? CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.JOURNAL_FLUSH_FAILED
        : CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.JOURNAL_ACKNOWLEDGEMENT_MISSING,
      message: explanation,
      explanation,
      reasonCode,
      context: {
        eventName: HARVESTER_EVENT_NAMES.ORDER_CANCELLATION_REQUESTED,
        symbol,
        side: order.side,
        clientOrderId: order.clientOrderId,
        ...(order.brokerOrderId === undefined ? {} : { brokerOrderId: order.brokerOrderId }),
        strategyId: StrategyId.COIN_GRABBER,
        intentReason: reason,
      },
      ...(underlyingError === undefined ? {} : { cause: underlyingError }),
    })
  return { error,
explanation }
}

async function prepareOwnedBuyCancellation({ context, order, reason, reasonPrefix, pauseOnFailure }) {
  const { market: { symbol } } = order
  const eligibility = await context.ensureCancellationEligible({
    symbol,
    order,
    reason: `${reasonPrefix}_BUY_CANCELLATION_INELIGIBLE`,
    pauseOnFailure,
  })
  if (!eligibility.ok) {
    const reasonCode = `${reasonPrefix}_BUY_CANCELLATION_INELIGIBLE`
    const explanation = eligibility.errors?.[0]?.explanation ??
      `REASON: BUY cancellation for ${symbol} was blocked because cancellation eligibility was not proven.`
    return {
      ...eligibility,
      pauseReason: reasonCode,
      reasonCode,
      explanation,
    }
  }
  const reasonCode = `${reasonPrefix}_BUY_CANCEL_INTENT_NOT_DURABLE`
  const intent = await context.publishDurableIntent({
    eventName: HARVESTER_EVENT_NAMES.ORDER_CANCELLATION_REQUESTED,
    reasonCode,
    dataResult: mapOrderCancellationRequestedData({
      order,
      reason,
    }),
  })
  if (intent.ok) {
    return undefined
  }
  const { error, explanation } = createDurableIntentFailure({
    intent,
    order,
    reason,
    reasonCode,
  })
  if (pauseOnFailure) {
    await context.pause({
      symbol,
      reason: reasonCode,
      reasonCode,
      explanation,
      error,
    })
  }
  return createBuyCancellationFailure({
    error,
    errors: [error],
    pauseReason: reasonCode,
    explanation,
  })
}

async function invokeOwnedBuyCancellation({ context, order, reason, reasonPrefix, pauseOnFailure }) {
  try {
    return await context.cancelOrderWithOperationalState({
      order,
      reason,
    })
  } catch (error) {
    return context.markCancellationUnknown({
      symbol: order.market.symbol,
      order,
      reason: `${reasonPrefix  }_BUY_CANCELLATION_UNCONFIRMED`,
      error,
      pauseOnFailure,
    })
  }
}

function isNotSentCancellationResult(result) {
  return result?.cancellationOutcome === "NOT_SENT" ||
    result?.outcome === "NOT_SENT" ||
    result?.data?.outcome === "NOT_SENT"
}

function matchesOwnedBuyCancellationIdentity({ cancellation, order }) {
  return cancellation.clientOrderId === order.clientOrderId &&
    cancellation.brokerOrderId === order.brokerOrderId &&
    cancellation.market.id === order.market.id &&
    cancellation.side === "BUY"
}

function isTerminalOwnedBuyCancellation(cancellation) {
  return ["CANCELED", "FILLED", "REJECTED", "EXPIRED"].includes(cancellation.status)
}

function resolveCancellationFailureDetails({
  error,
  result,
  reasonPrefix,
  reasonSuffix,
  order,
}) {
  const reasonCode = error?.reasonCode ?? result?.reasonCode ??
    `${reasonPrefix}_BUY_CANCELLATION_${reasonSuffix}`
  const explanation = error?.explanation ?? result?.explanation ??
    `REASON: BUY cancellation for ${order.market.symbol} was blocked because ${reasonCode}.`
  return { reasonCode,
explanation }
}

async function markOwnedBuyCancellationFailure({
  context,
  order,
  reasonPrefix,
  reasonSuffix,
  error,
  pauseOnFailure,
  unknown = false,
  result,
}) {
  const { reasonCode, explanation } = resolveCancellationFailureDetails({
    error,
    result,
    reasonPrefix,
    reasonSuffix,
    order,
  })
  const handler = unknown ? context.markCancellationUnknown : context.markCancellationFailure
  const failure = await handler({
    symbol: order.market.symbol,
    order,
    reason: reasonCode,
    reasonCode,
    explanation,
    error,
    cancellationResultOk: result?.ok,
    cancellationOutcome: result?.cancellationOutcome ?? result?.outcome ?? result?.data?.outcome,
    pauseOnFailure,
  })
  return {
    ...failure,
    pauseReason: reasonCode,
    reasonCode,
    explanation,
  }
}

async function validateOwnedBuyCancellationResponse({ context, order, result, reasonPrefix, pauseOnFailure }) {
  if (!result?.ok || !(result.data instanceof CanonicalOrder)) {
    const error = result?.errors?.[0] ?? new Error(`Broker did not confirm a canonical BUY cancellation during ${reasonPrefix}`)
    const reasonSuffix = isNotSentCancellationResult(result) ? "NOT_SENT" : "UNCONFIRMED"
    return markOwnedBuyCancellationFailure({
      context,
      order,
      reasonPrefix,
      reasonSuffix,
      error,
      pauseOnFailure,
      result,
    })
  }
  const cancellation = result.data
  if (!matchesOwnedBuyCancellationIdentity({
    cancellation,
    order,
  })) {
    return markOwnedBuyCancellationFailure({
      context,
      order,
      reasonPrefix,
      reasonSuffix: "IDENTITY_MISMATCH",
      error: new Error(`BUY cancellation response does not match the owned order during ${reasonPrefix}`),
      pauseOnFailure,
      unknown: true,
    })
  }
  if (!isTerminalOwnedBuyCancellation(cancellation)) {
    return markOwnedBuyCancellationFailure({
      context,
      order,
      reasonPrefix,
      reasonSuffix: "UNCONFIRMED",
      error: new Error(`BUY cancellation did not return a terminal order state during ${reasonPrefix}`),
      pauseOnFailure,
      unknown: true,
    })
  }
  return {
    ok: true,
    data: cancellation,
  }
}
async function applyOwnedBuyCancellationToRegistry({ context, order, cancellation, reasonPrefix, pauseOnFailure }) {
  let update
  try {
    const currentOrder = context.state.registry.getOrder({
      clientOrderId: order.clientOrderId,
    })
    if (currentOrder?.status === "FILLED" && cancellation.status === "CANCELED") {
      return {
        ok: true,
        data: {
          reconciledOrder: currentOrder,
        },
      }
    }
    update = context.state.registry.applyUpdate({
      order: cancellation,
    })
  } catch (error) {
    return context.markCancellationUnknown({
      symbol: order.market.symbol,
      order,
      reason: `${reasonPrefix  }_BUY_CANCELLATION_RECONCILIATION_FAILED`,
      error,
      pauseOnFailure,
    })
  }
  if (update.unknown) {
    const error = new Error("BUY cancellation response is not registered as a Harvester-owned order")
    return context.markCancellationUnknown({
      symbol: order.market.symbol,
      order,
      reason: `${reasonPrefix  }_BUY_CANCELLATION_NOT_REGISTERED`,
      error,
      pauseOnFailure,
    })
  }
  context.state.registry = update.registry
  const reconciledOrder = context.state.registry.getOrder({
    clientOrderId: order.clientOrderId,
  })
  if (update.stale && !["CANCELED", "FILLED", "REJECTED", "EXPIRED"].includes(reconciledOrder.status)) {
    const error = new Error("BUY cancellation response is stale and the owned order remains open")
    return context.markCancellationUnknown({
      symbol: order.market.symbol,
      order: reconciledOrder,
      reason: `${reasonPrefix  }_BUY_CANCELLATION_UNCONFIRMED`,
      error,
    })
  }
  return {
    ok: true,
    data: {
      reconciledOrder,
    },
  }
}

async function readOwnedBuyExecutionHistory({ context, order }) {
  try {
    return await context.broker.getFills({
      symbol: order.market.symbol,
      orderId: order.brokerOrderId,
    })
  } catch (error) {
    return toResult({
      error,
    })
  }
}

function validateOwnedBuyExecutionHistory({ order, fillsResult, reasonPrefix }) {
  if (!fillsResult?.ok || !Array.isArray(fillsResult.data)) {
    return {
      ok: false,
      error: fillsResult?.errors?.[0] ?? new Error(`Unable to reconcile BUY execution history during ${  reasonPrefix}`),
    }
  }
  const fillsById = new Map()
  for (const fill of fillsResult.data) {
    if (!matchesOwnedBuyExecutionIdentity({
      fill,
      order,
    })) {
      return {
        ok: false,
        error: new Error(`BUY execution history contains a fill for a different order during ${  reasonPrefix}`),
        reason: `${reasonPrefix  }_BUY_FILL_IDENTITY_MISMATCH`,
      }
    }
    const previous = fillsById.get(fill.id)
    if (previous && JSON.stringify(previous.value) !== JSON.stringify(fill.value)) {
      return {
        ok: false,
        error: new Error(`BUY execution history contains conflicting duplicate fill facts during ${  reasonPrefix}`),
        reason: `${reasonPrefix  }_BUY_FILL_IDENTITY_MISMATCH`,
      }
    }
    if (!previous) {
      fillsById.set(fill.id, fill)
    }
  }
  const fills = [...fillsById.values()].sort((...entries) => {
    const [left, right] = entries
    if (left.executedAt !== undefined && right.executedAt !== undefined &&
        left.executedAt !== right.executedAt) {
      return left.executedAt - right.executedAt
    }
    return left.tradeId.localeCompare(right.tradeId)
  })
  return {
    ok: true,
    fills,
  }
}


function getOwnedBuyReconciledQuantity({ fills }) {
  return fills.reduce((...entries) => {
    const [total, fill] = entries
    return addDecimal({ left: total, 
      right: fill.quantity.amount })
  }, "0")
}

async function applyOwnedBuyExecutionFills({ context, order, fills, reasonPrefix }) {
  let reconciled = 0
  for (const fill of fills) {
    const currentOrder = context.state.registry.getOrder({
      clientOrderId: order.clientOrderId,
    }) ?? order
    const processed = await context.processExecutionFillTransition({
      order: currentOrder,
      fill,
    })
    if (!processed.ok) {
      const errors = processed.errors ?? [new Error(`BUY fill accounting failed during ${  reasonPrefix}`)]
      return {
        ok: false,
        errors,
      }
    }
    reconciled += 1
  }
  return {
    ok: true,
    data: {
      reconciled,
    },
  }
}

async function reconcileOwnedBuyCancellationFills({
  context,
  order,
  cancellation,
  reasonPrefix,
  pauseOnFailure,
}) {
  const fillsResult = await readOwnedBuyExecutionHistory({
    context,
    order,
    reasonPrefix,
  })
  const validation = validateOwnedBuyExecutionHistory({
    order,
    fillsResult,
    reasonPrefix,
  })
  if (!validation.ok) {
    if (pauseOnFailure) {
      await context.pause({
        symbol: order.market.symbol,
        reason: validation.reason ?? `${reasonPrefix}_BUY_FILL_RECONCILIATION_FAILED`,
        error: validation.error,
      })
    }
    return createBuyCancellationFailure({
      error: validation.error,
      pauseReason: validation.reason ?? `${reasonPrefix}_BUY_FILL_RECONCILIATION_FAILED`,
    })
  }
  const reconciledQuantity = getOwnedBuyReconciledQuantity({
    fills: validation.fills,
  })
  if (compareDecimal({
    left: reconciledQuantity,
    right: cancellation.executedQuantity.amount,
  }) !== 0) {
    const error = new Error(`BUY execution history does not match the terminal order executed quantity during ${reasonPrefix}`)
    if (pauseOnFailure) {
      await context.pause({
        symbol: order.market.symbol,
        reason: `${reasonPrefix}_BUY_EXECUTED_QUANTITY_MISMATCH`,
        error,
      })
    }
    return createBuyCancellationFailure({
      error,
      pauseReason: `${reasonPrefix}_BUY_EXECUTED_QUANTITY_MISMATCH`,
    })
  }
  return applyOwnedBuyExecutionFills({
    context,
    order,
    fills: validation.fills,
    reasonPrefix,
  })
}
function publishOwnedBuyCancellationResult({ context, reconciledOrder, fills, reasonPrefix }) {
  if (reconciledOrder.status === "CANCELED") {
    context.publishOrderCancelled({ order: reconciledOrder })
    return toResult({
      data: {
        canceled: 1,
        reconciled: fills.data?.reconciled ?? 0,
      },
    })
  }
  const error = new Error(`The BUY order reached ${reconciledOrder.status} before ${reasonPrefix} cancellation completed`)
  context.publishOrderCancelFailed({
    order: reconciledOrder,
    outcome: `${reconciledOrder.status}_DURING_${reasonPrefix}`,
    error,
  })
  return toResult({
    data: {
      canceled: 0,
      reconciled: fills.data?.reconciled ?? 0,
    },
  })
}

async function prepareSingleOwnedBuyCancellation({ context, order, reason, reasonPrefix }) {
  const prepared = await prepareOwnedBuyCancellation({
    context,
    order,
    reason,
    reasonPrefix,
    pauseOnFailure: false,
  })
  if (!prepared) {
    return undefined
  }
  const pauseReason = prepared.pauseReason ?? `${reasonPrefix}_BUY_CANCELLATION_INELIGIBLE`
  return {
    ...prepared,
    pauseReason,
    reasonCode: prepared.reasonCode ?? pauseReason,
    explanation: prepared.explanation ?? prepared.errors?.[0]?.explanation ??
      `REASON: BUY cancellation for ${order.market.symbol} was blocked before broker I/O.`,
  }
}

async function executeSingleOwnedBuyCancellation({ context, order, reason, reasonPrefix }) {
  const result = await invokeOwnedBuyCancellation({
    context,
    order,
    reason,
    reasonPrefix,
    pauseOnFailure: false,
  })
  const validated = await validateOwnedBuyCancellationResponse({
    context,
    order,
    result,
    reasonPrefix,
    pauseOnFailure: false,
  })
  if (!validated?.ok) {
    return {
      ...validated,
      pauseReason: validated.pauseReason ?? `${reasonPrefix}_BUY_CANCELLATION_UNCONFIRMED`,
    }
  }
  return validated
}

async function reconcileSingleOwnedBuyCancellation({ context, order, cancellation, reasonPrefix }) {
  const fills = await reconcileOwnedBuyCancellationFills({
    context,
    order,
    cancellation,
    reasonPrefix,
    pauseOnFailure: false,
  })
  const registryResult = await applyOwnedBuyCancellationToRegistry({
    context,
    order,
    cancellation,
    reasonPrefix,
    pauseOnFailure: false,
  })
  if (!registryResult?.ok) {
    return {
      ...registryResult,
      pauseReason: registryResult.pauseReason ?? `${reasonPrefix}_BUY_CANCELLATION_RECONCILIATION_FAILED`,
    }
  }
  const { reconciledOrder } = registryResult.data
  if (!fills.ok) {
    return fills
  }
  return publishOwnedBuyCancellationResult({
    context,
    reconciledOrder,
    fills,
    reasonPrefix,
  })
}

async function cancelSingleOwnedBuyOrder({ context, order, reason, reasonPrefix }) {
  const prepared = await prepareSingleOwnedBuyCancellation({
    context,
    order,
    reason,
    reasonPrefix,
  })
  if (prepared) {
    return prepared
  }
  const validated = await executeSingleOwnedBuyCancellation({
    context,
    order,
    reason,
    reasonPrefix,
  })
  if (!validated.ok) {
    return validated
  }
  return reconcileSingleOwnedBuyCancellation({
    context,
    order,
    cancellation: validated.data,
    reasonPrefix,
  })
}

function recordOwnedBuyCancellationFailure({ errors, failureBySymbol, order, result, fallbackReason }) {
  const orderErrors = result.errors ?? [new Error("Owned BUY cancellation failed")]
  const error = orderErrors[0]
  const reasonCode = result.reasonCode ?? result.pauseReason ?? fallbackReason
  const explanation = result.explanation ?? error?.explanation ??
    `REASON: Owned BUY cancellation for ${order.market.symbol} was blocked: ${error?.message ?? "failure detail unavailable"}`
  errors.push(...orderErrors)
  if (!failureBySymbol.has(order.market.symbol)) {
    failureBySymbol.set(order.market.symbol, {
      symbol: order.market.symbol,
      clientOrderId: order.clientOrderId,
      ...(order.brokerOrderId === undefined ? {} : { brokerOrderId: order.brokerOrderId }),
      reason: reasonCode,
      reasonCode,
      explanation,
      error,
    })
  }
}

async function cancelAndRecordOwnedBuyOrder({
  context,
  order,
  reason,
  reasonPrefix,
  errors,
  failureBySymbol,
}) {
  const result = await cancelSingleOwnedBuyOrder({
    context,
    order,
    reason,
    reasonPrefix,
  })
  if (!result?.ok) {
    recordOwnedBuyCancellationFailure({
      errors,
      failureBySymbol,
      order,
      result,
      fallbackReason: `${reasonPrefix}_BUY_CANCELLATION_UNCONFIRMED`,
    })
    return undefined
  }
  const reconciledOrder = context.state.registry.getOrder({
    clientOrderId: order.clientOrderId,
    brokerOrderId: order.brokerOrderId,
  })
  if (reconciledOrder?.status === "UNKNOWN") {
    const error = new Error("Owned BUY cancellation outcome remains UNKNOWN")
    recordOwnedBuyCancellationFailure({
      errors,
      failureBySymbol,
      order,
      result: {
        errors: [error],
        pauseReason: `${reasonPrefix}_BUY_CANCELLATION_UNCONFIRMED`,
      },
      fallbackReason: `${reasonPrefix}_BUY_CANCELLATION_UNCONFIRMED`,
    })
    return undefined
  }
  return result.data
}

async function pauseOwnedBuyCancellationFailures({
  context,
  activeBuyOrders,
  failureBySymbol,
  errors,
  reasonPrefix,
}) {
  const affectedSymbols = [...new Set(activeBuyOrders.map((order) => order.market.symbol))]
  for (const symbol of affectedSymbols) {
    const failure = failureBySymbol.get(symbol)
    const reasonCode = failure?.reasonCode ?? `${reasonPrefix}_BUY_CANCELLATION_UNCONFIRMED`
    const error = failure?.error ?? errors[0]
    const explanation = failure?.explanation ?? error?.explanation ??
      `REASON: Owned BUY cancellation for ${symbol} remains unresolved.`
    await context.pause({
      symbol,
      reason: reasonCode,
      reasonCode,
      explanation,
      error,
    })
  }
}

async function cancelActiveOwnedBuyOrders({
  context,
  activeBuyOrders,
  reason,
  reasonPrefix,
  pauseOnFailure,
}) {
  const errors = []
  const failureBySymbol = new Map()
  let canceled = 0
  let reconciled = 0
  for (const order of activeBuyOrders) {
    const result = await cancelAndRecordOwnedBuyOrder({
      context,
      order,
      reason,
      reasonPrefix,
      errors,
      failureBySymbol,
    })
    canceled += result?.canceled ?? 0
    reconciled += result?.reconciled ?? 0
  }
  if (errors.length > 0) {
    if (pauseOnFailure) {
      await pauseOwnedBuyCancellationFailures({
        context,
        activeBuyOrders,
        failureBySymbol,
        errors,
        reasonPrefix,
      })
    }
    const failureReasons = Object.freeze([...failureBySymbol.values()].map((failure) => Object.freeze({
      symbol: failure.symbol,
      clientOrderId: failure.clientOrderId,
      ...(failure.brokerOrderId === undefined ? {} : { brokerOrderId: failure.brokerOrderId }),
      reasonCode: failure.reasonCode,
      explanation: failure.explanation,
    })))
    const failed = toResult({ errors })
    return {
      ...failed,
      failureReasons,
      ...(failureReasons.length === 1
        ? {
          reasonCode: failureReasons[0].reasonCode,
          explanation: failureReasons[0].explanation,
        }
        : {}),
    }
  }
  return toResult({
    data: {
      canceled,
      reconciled,
    },
  })
}
async function cancelOwnedBuyOrdersTransition({ context, options }) {
  const reason = options.reason === undefined ? "PROCESS_SHUTDOWN" : options.reason
  const reasonPrefix = getBuyCancellationReasonPrefix({
    reason,
  })
  const unresolvedUnknownBuyOrders = getUnknownOwnedBuyOrders({
    state: context.state,
    symbol: options.symbol,
    strategyId: options.strategyId ?? StrategyId.COIN_GRABBER,
  })
  if (unresolvedUnknownBuyOrders.length > 0) {
    return toResult({
      errors: [new Error("Owned BUY cancellation remains unresolved; authoritative reconciliation is required")],
    })
  }
  const activeBuyOrders = getActiveBuyOrdersToCancel({
    state: context.state,
    onlySymbol: options.symbol,
    strategyId: options.strategyId,
  })
  return cancelActiveOwnedBuyOrders({
    context,
    activeBuyOrders,
    reason,
    reasonPrefix,
    pauseOnFailure: options.pauseOnFailure === undefined ? true : options.pauseOnFailure,
  })
}

export function createConservativeOrderCancellationCommand({
  dependencies,
  state,
} = {}) {
  const {
    broker,
    eventPublisher,
    onOperationalStateCancellationIntent,
    onOperationalStateCancellationOutcome,
    logger,
  } = dependencies
  return (options = {}) => cancelOrderWithOperationalStateTransition({
    dependencies: {
      broker,
      eventPublisher,
      onOperationalStateCancellationIntent,
      onOperationalStateCancellationOutcome,
      logger,
      state,
    },
    ...options,
  })
}

export function createConservativeOwnedBuyCancellationWorkflow({ context } = {}) {
  return (options = {}) => cancelOwnedBuyOrdersTransition({
    context,
    options,
  })
}

export { matchesOwnedBuyExecutionIdentity }
