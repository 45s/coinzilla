import { emitSafeOrderDiagnostic } from "./emit-safe-order-diagnostic.js"

/**
 * Wrap a logger so LPR trace records are opt-in, sanitized and failure-isolated,
 * while ordinary operational warnings continue to reach the original logger.
 *
 * @param {object} input Logger and diagnostic enablement.
 * @returns {object|undefined} Trace-aware logger facade.
 */
export function createLprOrderTraceLogger({ logger, enabled = false } = {}) {
  if (!logger) {
    return undefined
  }
  return {
    warn(...args) {
      const [record] = args
      if (typeof record?.message === "string" &&
          record.message.startsWith("LPR_ORDER_TRACE ")) {
        if (enabled === true) {
          emitSafeOrderDiagnostic({
            logger,
            record,
          })
        }
        return undefined
      }
      return logger.warn?.(...args)
    },
  }
}
