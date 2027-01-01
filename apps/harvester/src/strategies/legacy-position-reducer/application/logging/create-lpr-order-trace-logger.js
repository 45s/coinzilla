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

function hasFinalSubmissionOutcome(data = {}) {
  return data.submitted === true ||
    data.deferred === true ||
    data.rejected === true ||
    data.allowed === false
}

function getFinalSubmissionReasonCode(data = {}) {
  if (data.reasonCode) {
    return data.reasonCode
  }
  return isReasonCode(data.reason) ? data.reason : null
}

function resolveFinalSubmissionReasonFromData({ data, reasonCode } = {}) {
  if (data.explanation) {
    return data.explanation
  }
  if (data.reasonText) {
    return data.reasonText
  }
  if (!data.reason) {
    return null
  }
  if (!isReasonCode(data.reason)) {
    return data.reason
  }
  return FINAL_SUBMISSION_REASON_DESCRIPTIONS[data.reason] ??
    `Order submission was deferred because final execution gate ${reasonCode ?? data.reason} rejected the action.`
}

function resolveFinalSubmissionReasonFallback({ data, result, reasonCode } = {}) {
  const errorMessage = result?.errors?.[0]?.message
  if (errorMessage) {
    return errorMessage
  }
  if (data.submitted === true) {
    return "The broker acknowledged the order submission."
  }
  if (data.rejected === true) {
    return "The broker rejected the order submission."
  }
  if (data.allowed === false) {
    return "The final submission authorization gate denied the action."
  }
  if (reasonCode) {
    return `Order submission was deferred because final execution gate ${reasonCode} rejected the action.`
  }
  return "Order submission was deferred by a final execution gate."
}

function resolveFinalSubmissionReason({ data, result, reasonCode } = {}) {
  return resolveFinalSubmissionReasonFromData({
    data,
    reasonCode,
  }) ?? resolveFinalSubmissionReasonFallback({
    data,
    result,
    reasonCode,
  })
}

function createFinalSubmissionDiagnostic({ record } = {}) {
  const result = record?.result
  const data = result?.data ?? {}
  if (!hasFinalSubmissionOutcome(data)) {
    return null
  }

  const decision = data.decision ?? {}
  const reasonCode = getFinalSubmissionReasonCode(data)
  const reason = resolveFinalSubmissionReason({
    data,
    result,
    reasonCode,
  })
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
