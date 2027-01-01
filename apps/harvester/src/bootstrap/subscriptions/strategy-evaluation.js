import { isLegacyPositionReducerStrategyId, StrategyId } from "../../shared/domain/strategy-ids.js"

function getStrategyEvaluationResult({ strategyId, processed } = {}) {
  if (isLegacyPositionReducerStrategyId(strategyId)) {
    return processed?.data?.legacyPositionReducer
  }
  if (strategyId === StrategyId.GRID) {
    return processed?.data?.grid
  }
  return processed?.data
}

export function resolveStrategyAction({ decision, hasDecision } = {}) {
  if (decision?.action) {
    return decision.action
  }
  if (Array.isArray(decision?.actions) && decision.actions.length > 0) {
    return decision.actions.map(({ side }) => side).join("+")
  }
  return hasDecision ? "NO_ACTION" : null
}

export function isSafeReasonCode(value) {
  return typeof value === "string" && /^[A-Z0-9_]{1,80}$/.test(value)
}

function resolveStrategyReasonCode({ decision, strategyResult, errorCode, skipped, hasDecision } = {}) {
  const candidates = [
    decision?.reasonCode,
    decision?.reason,
    strategyResult?.reasonCode,
    strategyResult?.reason,
    errorCode,
  ]
  const reasonCode = candidates.find(isSafeReasonCode)
  if (reasonCode) {
    return reasonCode
  }
  return skipped || !hasDecision ? "STRATEGY_DECISION_NOT_REPORTED" : null
}


export function isSafeStrategyReason(value) {
  return typeof value === "string" &&
    value.length > 0 &&
    value.length <= 512 &&
    /\s/.test(value) &&
    /^[A-Za-z0-9 _.,:;'()/%+=-]+$/.test(value) &&
    !/(api.?key|secret|access.?token|password|signature|authorization|cookie|credential|bearer)\s*[:=]\s*\S+|https?:\/\/|mongodb(?:\+srv)?:\/\//i.test(value)
}

function resolveStrategyReason({
  decision,
  strategyResult,
  errorCode,
  errorMessage,
  failed,
  skipped,
  hasDecision,
} = {}) {
  const candidates = [
    decision?.explanation,
    decision?.reason,
    strategyResult?.explanation,
    strategyResult?.reason,
    errorMessage,
  ]
  const reason = candidates.find(isSafeStrategyReason)
  if (reason) {
    return reason
  }
  if (failed) {
    return errorCode
      ? `Strategy evaluation failed with ${errorCode}.`
      : "Strategy evaluation failed without a classified error code."
  }
  if (skipped || !hasDecision) {
    return "Strategy evaluation was skipped because no strategy decision was returned."
  }
  return "The strategy returned a decision without a human-readable explanation."
}

function resolveStrategyEvaluationStatus({ failed, blocked, waiting, skipped, action } = {}) {
  if (failed) {
    return "FAILED"
  }
  if (blocked) {
    return "BLOCKED"
  }
  if (waiting) {
    return "WAITING"
  }
  if (skipped) {
    return "SKIPPED"
  }
  if (action === "NO_ACTION") {
    return "IDLE"
  }
  return "READY"
}

function resolveEvaluationCompletion({ failed, skipped } = {}) {
  if (failed) {
    return "FAILED"
  }
  return skipped ? "SKIPPED" : "COMPLETED"
}

function isStrategyEvaluationFailed(processed) {
  return processed?.ok !== true
}

function isStrategyEvaluationSkipped({ strategyResult, decision, hasDecision } = {}) {
  return strategyResult?.skipped === true ||
    decision?.outcome === "SKIPPED" ||
    !hasDecision
}

function isStrategyEvaluationBlocked(decision) {
  return decision?.outcome === "BLOCK" ||
    decision?.outcome === "BLOCKED" ||
    decision?.status === "BLOCKED"
}

function isStrategyEvaluationWaiting(decision) {
  return decision?.outcome === "WAIT" || decision?.status === "WAITING"
}

export function resolveStrategyEvaluation({ strategyId, processed } = {}) {
  const strategyResult = getStrategyEvaluationResult({ strategyId,
processed })
  const decision = strategyResult?.decision
  const hasDecision = Boolean(decision)
  const action = resolveStrategyAction({ decision,
hasDecision })
  const failed = isStrategyEvaluationFailed(processed)
  const skipped = isStrategyEvaluationSkipped({
    strategyResult,
    decision,
    hasDecision,
  })
  const blocked = isStrategyEvaluationBlocked(decision)
  const waiting = isStrategyEvaluationWaiting(decision)
  const errorCode = processed?.errors?.[0]?.code
  const errorMessage = processed?.errors?.[0]?.message
  const status = resolveStrategyEvaluationStatus({
    failed,
    blocked,
    waiting,
    skipped,
    action,
  })
  return {
    status,
    action,
    reasonCode: resolveStrategyReasonCode({
      decision,
      strategyResult,
      errorCode,
      skipped,
      hasDecision,
    }),
    reason: resolveStrategyReason({
      decision,
      strategyResult,
      errorCode,
      errorMessage,
      failed,
      skipped,
      hasDecision,
    }),
    errorCode: isSafeReasonCode(errorCode) ? errorCode : null,
    evaluationStatus: resolveEvaluationCompletion({ failed,
skipped }),
    evaluationId: decision?.evaluationId ?? null,
    decisionId: decision?.decisionId ?? null,
  }
}
