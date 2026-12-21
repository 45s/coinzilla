import { emitSafeOrderDiagnostic } from "./emit-safe-order-diagnostic.js"

/**
 * Route LPR diagnostic traces to DEBUG after allowlist sanitization. The legacy
 * enabled option is accepted for compatibility but no longer suppresses traces.
 *
 * @param {object} input Logger and legacy diagnostic option.
 * @returns {object|undefined} Trace-aware logger facade.
 */
export function createLprOrderTraceLogger({ logger } = {}) {
  if (!logger) {
    return undefined
  }
  return {
    warn(...args) {
      const [record] = args
      if (typeof record?.message === "string" &&
          record.message.startsWith("LPR_ORDER_TRACE ")) {
        emitSafeOrderDiagnostic({
          logger,
          record: {
            strategyId: "legacy-position-reducer",
            ...record,
          },
          level: "debug",
        })
        return undefined
      }
      return logger.warn?.(...args)
    },
  }
}
