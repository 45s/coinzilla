import { StrategyDecisionExecutionError, STRATEGY_DECISION_EXECUTION_ERROR_CODES } from "../errors/strategy-decision-execution-error.js"
import { toResult } from "@coinzilla/utils"
import { traceExecutionDiagnostic, getOwnershipMetadata } from "./execution-context.js"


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
      : [new StrategyDecisionExecutionError({ code: STRATEGY_DECISION_EXECUTION_ERROR_CODES.DURABLE_SUBMISSION_OUTCOME_NOT_ACKNOWLEDGED,
message: "Durable order-submission outcome was not acknowledged" })],
  })
}


export async function persistDurableSubmissionOutcome({ context, order, outcome, purpose, ownership } = {}) {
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
