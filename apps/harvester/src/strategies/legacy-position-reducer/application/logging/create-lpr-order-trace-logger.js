import { emitSafeOrderDiagnostic } from "../../../../application/logging/emit-safe-order-diagnostic.js"

const LPR_TRACE_MESSAGE_PREFIX = "LPR_ORDER_TRACE "
const RUNTIME_TRANSITION_RESULT_MESSAGE = "LPR_ORDER_TRACE runtime.transition.result"
const LOG_METHODS = Object.freeze([
  "trace",
  "debug",
  "info",
  "warn",
  "warning",
  "error",
  "success",
  "system",
])
const FINAL_SUBMISSION_REASON_DESCRIPTIONS = Object.freeze({
  ACCOUNT_SAFETY_BLOCKER_ACTIVE: "Order submission was deferred because an account-wide safety blocker is active.",
  DYNAMIC_ORDER_PRICE_BOUNDS_UNAVAILABLE: "Order submission was deferred because authoritative current order-price bounds could not be resolved.",
  MARKET_PRICE_NOT_FRESH: "Order submission was deferred because the accepted market price is stale or unavailable.",
})

function isReasonCode(value) {
  return typeof value === "string" && /^[A-Z0-9_]{1,80}$/.test(value)
}

function ensureLprReasonPrefix(reason) {
  if (typeof reason !== "string" || !reason.trim()) {
    return "REASON: The final LPR submission outcome did not include an explanation."
  }
  return reason.startsWith("REASON: ") ? reason : `REASON: ${reason}`
}

function createFinalSubmissionDiagnostic({ record } = {}) {
  const result = record?.result
  const data = result?.data ?? {}
  const isFinalSubmissionOutcome = data.submitted === true ||
    data.deferred === true ||
    data.rejected === true ||
    data.allowed === false
  if (!isFinalSubmissionOutcome) {
    return null
  }

  const decision = data.decision ?? {}
  const reasonCode = data.reasonCode ??
    (isReasonCode(data.reason) ? data.reason : null)
  const reason = data.explanation ??
    data.reasonText ??
    (data.reason
      ? isReasonCode(data.reason)
        ? FINAL_SUBMISSION_REASON_DESCRIPTIONS[data.reason] ??
          `Order submission was deferred because final execution gate ${data.reason} rejected the action.`
        : data.reason
      : null) ??
    result?.errors?.[0]?.message ??
    (data.submitted
      ? "The broker acknowledged the order submission."
      : data.rejected
        ? "The broker rejected the order submission."
        : data.allowed === false
          ? "The final submission authorization gate denied the action."
          : "Order submission was deferred by a final execution gate.")

  const policyReason = decision.explanation ?? decision.reason ?? record.reason
  return {
    reasonCode,
    reason: ensureLprReasonPrefix(reason),
    policyReasonCode: decision.reasonCode ?? record.reasonCode ?? null,
    policyReason: policyReason ? ensureLprReasonPrefix(policyReason) : null,
  }
}

function emitTrace({ logger, method, args, enabled }) {
  const [record] = args
  if (typeof record?.message !== "string" ||
      !record.message.startsWith(LPR_TRACE_MESSAGE_PREFIX)) {
    return logger?.[method]?.(...args)
  }
  let level = "debug"
  if (method === "error") {
    level = "error"
  } else if (method === "info") {
    level = "info"
  } else if (enabled === true) {
    level = "warn"
  }
  const submissionDiagnostic = record.message === RUNTIME_TRANSITION_RESULT_MESSAGE
    ? createFinalSubmissionDiagnostic({ record })
    : null
  emitSafeOrderDiagnostic({
    logger,
    record: {
      ...record,
      ...(submissionDiagnostic ?? {}),
      strategyId: "legacy-position-reducer",
    },
    level,
  })
  return undefined
}

/**
 * Create an LPR-only logger facade that sanitizes order traces and routes them
 * to DEBUG by default or WARN when the existing diagnostic flag is enabled.
 * Unrelated application log records retain their original severity.
 *
 * @param {object} input Logger and optional diagnostic flag.
 * @returns {object|undefined} Trace-aware logger facade.
 */
export function createLprOrderTraceLogger({ logger, enabled = false } = {}) {
  if (!logger) {
    return undefined
  }
  return Object.freeze(Object.fromEntries(LOG_METHODS.map((method) => [
    method,
    (...args) => emitTrace({
      logger,
      method,
      args,
      enabled,
    }),
  ])))
}
