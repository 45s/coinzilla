import { toResult } from "@coinzilla/utils"
import { traceExecutionDiagnostic, createExecutionContext, validateDecision, createPendingOrderCandidates } from "./execute-strategy-decision/execution-context.js"
import { preparePendingSubmission } from "./execute-strategy-decision/submission-intent.js"
import { submitBrokerOrder } from "./execute-strategy-decision/broker-order-placement.js"


export async function executePendingOrders({ context, pendingOrders } = {}) {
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


export function traceStrategyDecisionExecutionError({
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


export async function executeStrategyDecision({ context, decision, marketMetadata } = {}) {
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
