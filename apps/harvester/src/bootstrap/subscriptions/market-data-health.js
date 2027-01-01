import { normalizeStrategyId } from "../../shared/domain/strategy-ids.js"
import {
  isSafeReasonCode,
  isSafeStrategyReason,
  resolveStrategyAction,
  resolveStrategyEvaluation,
} from "./strategy-evaluation.js"

function getObservationTime(now) {
  const observedAt = typeof now === "function" ? now() : Date.now()
  return Number.isSafeInteger(observedAt) && observedAt > 0 ? observedAt : Date.now()
}

function resolveStrategyRoutes({ executionRoutes = [], symbol } = {}) {
  const strategyIds = new Set()
  for (const route of executionRoutes) {
    if (route.symbol === symbol && typeof route.strategyId === "string") {
      strategyIds.add(normalizeStrategyId({ strategyId: route.strategyId }))
    }
  }
  return [...strategyIds]
}

function getStrategyHealthState({ intakeState, strategyId } = {}) {
  intakeState.strategyHealth ??= {}
  intakeState.strategyHealth[strategyId] ??= {
    eventDelivery: {
      status: "WAITING",
      receivedCount: 0,
      lastReceivedAt: null,
      reasonCode: "NO_MARKET_EVENT_RECEIVED",
      reason: "No market event has been received for this strategy and market.",
    },
    evaluation: {
      status: "WAITING",
      count: 0,
      lastEvaluatedAt: null,
      durationMs: null,
      reasonCode: "EVALUATION_NOT_STARTED",
      reason: "Evaluation has not started because no market event has arrived.",
    },
    decision: {
      status: "WAITING",
      action: null,
      reasonCode: "EVALUATION_NOT_STARTED",
      reason: "No decision is available because this strategy has not been evaluated.",
    },
  }
  return intakeState.strategyHealth[strategyId]
}

export function recordStrategyMarketEvent({ executionRoutes, symbol, intakeState, now } = {}) {
  for (const strategyId of resolveStrategyRoutes({ executionRoutes,
symbol })) {
    const state = getStrategyHealthState({ intakeState,
strategyId })
    state.eventDelivery = {
      status: "RECEIVED",
      receivedCount: state.eventDelivery.receivedCount + 1,
      lastReceivedAt: getObservationTime(now),
      reasonCode: null,
      reason: null,
    }
  }
}

function updateStrategyMarketHealth({ state, result, priceEvent, intakeState, now, durationMs, priceFresh } = {}) {
  const previousStatus = state.decision.status
  const previousReasonCode = state.decision.reasonCode
  const previousReason = state.decision.reason
  const evaluatedAt = getObservationTime(now)
  const count = state.evaluation.count + 1
  state.evaluation = {
    status: result.evaluationStatus,
    count,
    lastEvaluatedAt: evaluatedAt,
    durationMs,
    reasonCode: result.reasonCode,
    reason: result.reason,
    errorCode: result.errorCode,
  }
  state.decision = {
    status: result.status,
    action: result.action,
    reasonCode: result.reasonCode,
    reason: result.reason,
    evaluationId: result.evaluationId,
    decisionId: result.decisionId,
  }
  state.inputSummary = {
    marketPrice: priceEvent?.price,
    priceFresh: priceFresh === true,
    bookFresh: intakeState.hasFreshWebSocketBook === true,
  }
  return { previousStatus,
previousReasonCode,
previousReason,
count }
}

function logStrategyMarketStatusTransition({
  logger,
  strategyId,
  symbol,
  result,
  previousStatus,
  previousReasonCode,
  previousReason,
  count,
  durationMs,
}) {
  if (previousStatus === result.status &&
      previousReasonCode === result.reasonCode &&
      previousReason === result.reason) {
    return
  }
  logger.info?.({
    message: "Harvester strategy market status changed",
    strategyId,
    symbol,
    status: result.status,
    action: result.action,
    reasonCode: result.reasonCode,
    reason: result.reason,
    evaluationCount: count,
    durationMs,
  })
}

function logStrategyMarketEvaluation({
  logger,
  symbol,
  strategyId,
  priceEvent,
  processed,
  intakeState,
  now,
  durationMs,
  priceFresh,
}) {
  const state = getStrategyHealthState({ intakeState,
strategyId })
  const result = resolveStrategyEvaluation({ strategyId,
processed })
  const transition = updateStrategyMarketHealth({
    state,
    result,
    priceEvent,
    intakeState,
    now,
    durationMs,
    priceFresh,
  })
  logStrategyMarketStatusTransition({
    logger,
    strategyId,
    symbol,
    result,
    ...transition,
    durationMs,
  })
  logger.debug?.({
    message: "Harvester strategy market evaluation completed",
    strategyId,
    symbol,
    status: result.status,
    action: result.action,
    reasonCode: result.reasonCode,
    reason: result.reason,
    evaluationId: result.evaluationId,
    decisionId: result.decisionId,
    evaluationCount: transition.count,
    durationMs,
  })
}

function resolveMarketPriceDecisionReason({ decision, data } = {}) {
  return [
    decision?.explanation,
    decision?.reason,
    data?.explanation,
    data?.reason,
  ].find(isSafeStrategyReason) ?? null
}

function resolveMarketPriceDecisionReasonCode({ decision, data } = {}) {
  return [
    decision?.reasonCode,
    decision?.reason,
    data?.reasonCode,
    data?.reason,
  ].find(isSafeReasonCode) ?? null
}

export function logMarketPriceEvaluation({
  logger,
  symbol,
  priceEvent,
  processed,
  executionRoutes = [],
  intakeState,
  now,
  durationMs,
  priceFresh,
}) {
  for (const strategyId of resolveStrategyRoutes({ executionRoutes,
symbol })) {
    logStrategyMarketEvaluation({
      logger,
      symbol,
      strategyId,
      priceEvent,
      processed,
      intakeState,
      now,
      durationMs,
      priceFresh,
    })
  }
  if (!processed?.ok) {
    return
  }
  const { decision } = processed.data ?? {}
  const action = resolveStrategyAction({ decision,
hasDecision: true })
  const reasonCode = resolveMarketPriceDecisionReasonCode({
    decision,
    data: processed.data,
  })
  const reason = resolveMarketPriceDecisionReason({
    decision,
    data: processed.data,
  })
  logger.debug?.({
    message: "Market price evaluated",
    symbol,
    price: priceEvent?.price,
    action,
    reasonCode,
    reason,
  })
}
