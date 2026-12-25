import { toResult } from "@coinzilla/utils"
import {
  LegacyPositionReducerTransitionError,
  LEGACY_POSITION_REDUCER_TRANSITION_ERROR_CODES,
} from "../domain/transition-error.js"

function getSubmissionFailureDetail({ error } = {}) {
  if (error instanceof Error) {
    return error.message
  }
  if (error && typeof error === "object") {
    const detail = [error.name, error.code, error.message]
      .filter((value) => typeof value === "string" && value.trim())
      .join(": ")
    if (detail) {
      return detail
    }
  }
  return error === undefined ? "no additional error details" : String(error)
}

function resolveSubmissionFailureReason({ reason, outcome } = {}) {
  return reason ?? outcome ?? "UNRESOLVED"
}

function createSubmissionFailureExplanation({ reason, outcome, detail } = {}) {
  const failureReason = resolveSubmissionFailureReason({
    reason,
    outcome,
  })
  if (failureReason === "SELL_INTENT_VALIDATION_FAILED") {
    return `REASON: LPR SELL submission was rejected by deterministic ownership validation before durable intent, cycle reservation, or broker placement. Account STOP is latched to block BUY admission until the ownership defect is corrected. Failure: ${detail}`
  }
  if (failureReason === "SELL_INTENT_PERSISTENCE_FAILED") {
    return `REASON: LPR SELL intent persistence failed before the sole-SELL reservation was created; broker placement was not attempted. Account STOP is required to block BUY admission until storage is reconciled. Failure: ${detail}`
  }
  return `REASON: LPR submission outcome (${failureReason}) is unresolved; the original order identity remains reserved and account STOP stays active pending reconciliation. Failure: ${detail}`
}

function createStopWorkflowUnavailableError({ order, error, reason, outcome } = {}) {
  return new LegacyPositionReducerTransitionError({
    message: "Legacy Position Reducer submission failure requires the durable global STOP workflow",
    code: LEGACY_POSITION_REDUCER_TRANSITION_ERROR_CODES.STOP_WORKFLOW_UNAVAILABLE,
    symbol: order?.market?.symbol,
    stage: "LPR_SELL_SUBMISSION_FAILURE_STOP",
    operation: "latchLegacyPositionReducerSubmissionFailure",
    context: {
      reason: resolveSubmissionFailureReason({
        reason,
        outcome,
      }),
      clientOrderId: order?.clientOrderId ?? null,
    },
    cause: error,
  })
}

function createSubmissionOrderIdentity({ order } = {}) {
  const clientOrderId = order?.clientOrderId
  if (typeof clientOrderId !== "string" || !clientOrderId.trim()) {
    return undefined
  }
  const brokerOrderId = order?.brokerOrderId
  return {
    clientOrderId,
    ...(typeof brokerOrderId === "string" && brokerOrderId.trim()
      ? { brokerOrderId }
      : {}),
  }
}

export async function latchLegacyPositionReducerSubmissionFailure({
  legacyPositionReducerStopWorkflow,
  order,
  reason,
  outcome,
  error,
} = {}) {
  if (typeof legacyPositionReducerStopWorkflow?.latch !== "function") {
    return toResult({
      error: createStopWorkflowUnavailableError({
        order,
        error,
        reason,
        outcome,
      }),
    })
  }
  const input = {
    explanation: createSubmissionFailureExplanation({
      reason,
      outcome,
      detail: getSubmissionFailureDetail({ error }),
    }),
  }
  const orderIdentity = createSubmissionOrderIdentity({ order })
  if (orderIdentity !== undefined) {
    input.orderIdentity = orderIdentity
  }
  return legacyPositionReducerStopWorkflow.latch(input)
}
