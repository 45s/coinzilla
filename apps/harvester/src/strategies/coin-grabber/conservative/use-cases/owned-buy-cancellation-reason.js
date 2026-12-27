export function getBuyCancellationReasonPrefix({ reason }) {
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
