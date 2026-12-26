import { sanitizeOrderDiagnosticRecord } from "../../domain/orders/sanitize-order-diagnostic.js"

/**
 * Emit an allowlisted order diagnostic without allowing logging failures to
 * change an order decision, submission, or lifecycle transition.
 *
 * @param {object} input Diagnostic logger and candidate record.
 * @returns {void}
 */
export function emitSafeOrderDiagnostic({ logger, record, level = "warn" } = {}) {
  try {
    logger?.[level]?.(sanitizeOrderDiagnosticRecord(record))
  } catch {
    // Diagnostics are observational and must never affect trading outcomes.
  }
}
