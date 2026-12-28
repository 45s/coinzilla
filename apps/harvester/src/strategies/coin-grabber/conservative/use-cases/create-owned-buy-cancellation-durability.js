import { HARVESTER_EVENT_NAMES, HARVESTER_EVENT_SOURCE } from "../../../../application/events/event-names.js"
import { mapStrategyPausedData } from "../../../../application/events/lifecycle-event-dtos.js"
import {
  createPauseBoundaryNotSentResult,
  handleCancellationRpcException,
  persistCancellationClassification,
  persistCancellationIntent,
  persistCancellationOutcome,
  reportCancellationBoundaryFailure,
} from "./create-owned-buy-cancellation-durable-outcomes.js"
export { reportCancellationBoundaryFailure } from "./create-owned-buy-cancellation-durable-outcomes.js"
import { logOrderLifecycle } from "../../../../application/logging/order-lifecycle-log.js"
import { CONSERVATIVE_DURABLE_INTENT_ERROR_CODES } from "./durable-intent-publication-error.js"
import { createCancellationBoundaryError } from "./owned-buy-cancellation-errors.js"

function requiresStrategySafetyPauseBoundary({
                                               state,
                                               symbol,
                                               reason,
                                             }) {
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
  reportCancellationBoundaryFailure({
      logger,
      error,
    })
  return createPauseBoundaryNotSentResult(error)
}

function mapStrategySafetyPauseEvent({
                                       state,
                                       order,
                                       reason,
                                       logger,
                                     }) {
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

async function publishStrategyPauseEvent({
                                           eventPublisher,
                                           data,
                                           order,
                                           reason,
                                           state,
                                           logger,
                                         }) {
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

async function publishStrategySafetyPauseEvent({
                                                 state,
                                                 eventPublisher,
                                                 order,
                                                 reason,
                                                 logger,
                                               }) {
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
  const dataResult = mapStrategySafetyPauseEvent({
    state,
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

async function executeBrokerCancellation({
                                           broker,
                                           callback,
                                           order,
                                           reason,
                                           logger,
                                           state,
                                           requireOperationalStateCancellationDurability = true,
                                         }) {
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
      required: requireOperationalStateCancellationDurability,
      order,
      reason,
      cancelResult,
      logger,
      state,
    })
  } catch (error) {
    return handleCancellationRpcException({
      error,
      required: requireOperationalStateCancellationDurability,
      callback,
      order,
      reason,
      logger,
      state,
    })
  }
}

async function recordNotSentCancellationOutcome({
  pauseGate,
  callback,
  required,
  order,
  reason,
  logger,
  state,
}) {
  const recordedOutcome = await persistCancellationOutcome({
    callback,
    required,
    order,
    reason,
    outcome: "NOT_SENT",
    logger,
    state,
  })
  if (recordedOutcome?.ok === false) {
    return {
      ...recordedOutcome,
      errors: [
        ...(pauseGate.errors ?? []),
        ...(recordedOutcome.errors ?? []),
      ],
    }
  }
  return pauseGate
}

async function cancelOrderWithOperationalStateTransition({
                                                           dependencies,
                                                           order,
                                                           reason,
                                                         }) {
  const {
    broker,
    onOperationalStateCancellationIntent,
    onOperationalStateCancellationOutcome,
    requireOperationalStateCancellationDurability,
    logger,
    state,
  } = dependencies
  const intentFailure = await persistCancellationIntent({
    callback: onOperationalStateCancellationIntent,
    required: requireOperationalStateCancellationDurability,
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
    return recordNotSentCancellationOutcome({
      pauseGate,
      callback: onOperationalStateCancellationOutcome,
      required: requireOperationalStateCancellationDurability,
      order,
      reason,
      logger,
      state,
    })
  }
  return executeBrokerCancellation({
    broker,
    callback: onOperationalStateCancellationOutcome,
    required: requireOperationalStateCancellationDurability,
    order,
    reason,
    logger,
    state,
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
    requireOperationalStateCancellationDurability,
    logger,
  } = dependencies
  const operationalStateDurabilityRequired =
    requireOperationalStateCancellationDurability ??
    (typeof onOperationalStateCancellationIntent === "function" ||
      typeof onOperationalStateCancellationOutcome === "function")
  return (options = {}) => cancelOrderWithOperationalStateTransition({
    dependencies: {
      broker,
      eventPublisher,
      onOperationalStateCancellationIntent,
      onOperationalStateCancellationOutcome,
      requireOperationalStateCancellationDurability: operationalStateDurabilityRequired,
      logger,
      state,
    },
    ...options,
  })
}
