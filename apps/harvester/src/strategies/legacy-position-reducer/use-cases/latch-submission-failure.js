import { toResult } from "@coinzilla/utils"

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
  const detail = getSubmissionFailureDetail({ error })
  const orderIdentity = typeof order?.clientOrderId === "string" && order.clientOrderId.trim()
    ? {
        clientOrderId: order.clientOrderId,
        ...(typeof order.brokerOrderId === "string" && order.brokerOrderId.trim()
          ? { brokerOrderId: order.brokerOrderId }
          : {}),
      }
    : undefined
  return legacyPositionReducerStopWorkflow.latch({
    explanation: `Legacy Position Reducer submission requires operator reconciliation (${reason ?? outcome ?? "UNRESOLVED"}): ${detail}`,
    ...(orderIdentity === undefined ? {} : { orderIdentity }),
  })
}

/** Historical Recovery Seller-named API alias is retained only for compatibility callers; current LPR code uses the canonical API. */
