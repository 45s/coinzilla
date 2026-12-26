import { emitSafeOrderDiagnostic } from "../../../../application/logging/emit-safe-order-diagnostic.js"

const LPR_TRACE_MESSAGE_PREFIX = "LPR_ORDER_TRACE "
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
  emitSafeOrderDiagnostic({
    logger,
    record: {
      ...record,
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
