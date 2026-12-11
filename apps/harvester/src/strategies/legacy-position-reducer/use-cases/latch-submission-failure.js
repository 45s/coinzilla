import { toResult } from "@coinzilla/utils"

export async function latchLegacyPositionReducerSubmissionFailure({
  legacyPositionReducerStopWorkflow,
  order,
  reason,
  outcome,
  error,
} = {}) {
  if (typeof legacyPositionReducerStopWorkflow?.latch !== "function") {
    return toResult({
      error: new Error("Legacy Position Reducer submission failure requires the durable global STOP workflow"),
    })
  }
  let detail = "no additional error details"
  if (error instanceof Error) {
    detail = error.message
  } else if (error !== undefined) {
    detail = String(error)
  }
  const orderIdentity = typeof order?.clientOrderId === "string" && order.clientOrderId.trim()
    ? {
        clientOrderId: order.clientOrderId,
        ...(typeof order.brokerOrderId === "string" && order.brokerOrderId.trim()
          ? { brokerOrderId: order.brokerOrderId }
          : {}),
      }
    : undefined
  return legacyPositionReducerStopWorkflow.latch({
    explanation: "Legacy Position Reducer submission requires operator reconciliation (" +
      (reason ?? outcome ?? "UNRESOLVED") + "): " + detail,
    ...(orderIdentity === undefined ? {} : { orderIdentity }),
  })
}

/** Historical Recovery Seller name is retained only for compatibility callers. */
export function latchRecoverySellerSubmissionFailure({
  recoverySellerStopWorkflow,
  legacyPositionReducerStopWorkflow,
  ...input
} = {}) {
  return latchLegacyPositionReducerSubmissionFailure({
    ...input,
    legacyPositionReducerStopWorkflow: legacyPositionReducerStopWorkflow ?? recoverySellerStopWorkflow,
  })
}
