/**
 * Ledger-owned console summaries for read-side accounting and synchronization failures.
 * The shared formatter is injected so generic logging infrastructure does not
 * depend on Ledger vocabulary or the Ledger bounded context.
 */

import { createConsoleRecordPresentation } from "../../../infrastructure/logging/create-console-record-presentation.js"

function addBoundedStringDetail({ details, key, value, maxLength } = {}) {
  if (typeof value === "string") {
    details[key] = value.slice(0, maxLength)
  }
}

function addNonNegativeSafeIntegerDetail({ details, key, value } = {}) {
  if (Number.isSafeInteger(value) && value >= 0) {
    details[key] = value
  }
}

function summarizeLedgerAccountingFailure({ data, message } = {}) {
  const details = {}
  addBoundedStringDetail({
    details,
    key: "symbol",
    value: data.symbol,
    maxLength: 16,
  })
  addBoundedStringDetail({
    details,
    key: "code",
    value: data.errorCode,
    maxLength: 64,
  })
  addBoundedStringDetail({
    details,
    key: "executionId",
    value: data.execution?.id,
    maxLength: 64,
  })
  addNonNegativeSafeIntegerDetail({
    details,
    key: "executedAt",
    value: data.execution?.executedAt,
  })
  addBoundedStringDetail({
    details,
    key: "trade",
    value: data.execution?.tradeId,
    maxLength: 32,
  })
  addBoundedStringDetail({
    details,
    key: "side",
    value: data.execution?.side,
    maxLength: 8,
  })
  addBoundedStringDetail({
    details,
    key: "debit",
    value: data.accountingFacts?.inventoryDebit,
    maxLength: 32,
  })
  addBoundedStringDetail({
    details,
    key: "remaining",
    value: data.accountingFacts?.remainingInventory,
    maxLength: 32,
  })
  return {
    message,
    details,
  }
}

function summarizeLedgerSyncCause({ causeChain, errorName } = {}) {
  const nestedCauses = Array.isArray(causeChain) ? causeChain.slice(1) : []
  const cause = nestedCauses.find((entry) => entry?.name !== "AggregateError"
    && (typeof entry?.code === "string" || Number.isSafeInteger(entry?.code)))
    ?? nestedCauses.find((entry) => entry?.name !== "AggregateError")
  const name = typeof cause?.name === "string" ? cause.name : errorName
  const code = typeof cause?.code === "string" || Number.isSafeInteger(cause?.code) ? cause.code : null
  if (typeof name !== "string") {
    return undefined
  }
  return code === null ? name.slice(0, 64) : `${name.slice(0, 48)}/${code}`
}

function summarizeLedgerHistorySynchronizationFailure({ data, message } = {}) {
  const details = {}
  if (Number.isSafeInteger(data.durationMs) && data.durationMs >= 0) {
    details.ms = data.durationMs
  }
  if (typeof data.currentMarket === "string") {
    details.market = data.currentMarket.slice(0, 16)
  }
  if (Array.isArray(data.marketsFailed)) {
    details.failed = data.marketsFailed
      .filter((symbol) => typeof symbol === "string")
      .slice(0, 3)
      .map((symbol) => symbol.slice(0, 16))
  }
  if (typeof data.errorCode === "string") {
    details.code = data.errorCode.slice(0, 64)
  }
  const cause = summarizeLedgerSyncCause({
    causeChain: data.causeChain,
    errorName: data.errorName,
  })
  if (cause !== undefined) {
    details.cause = cause
  }
  return {
    message,
    details,
  }
}

function summarizeLedgerConsoleFailure({ data, message } = {}) {
  if (message === "Ledger market accounting projection is unavailable") {
    return summarizeLedgerAccountingFailure({
      data,
      message,
    })
  }
  if ([
    "Ledger history synchronization failed",
    "Ledger history synchronization failed unexpectedly",
    "Ledger history synchronization partially completed",
    "Ledger history synchronization progress could not be persisted",
  ].includes(message)) {
    return summarizeLedgerHistorySynchronizationFailure({
      data,
      message,
    })
  }
  return null
}

/**
 * Create a Ledger-aware console summary using the shared presentation adapter.
 *
 * @param {object} options - Console record fields.
 * @returns {object} Shared console presentation with a bounded Ledger summary when applicable.
 */
export function createLedgerConsoleRecordPresentation({
  timestamp,
  level,
  method,
  data,
} = {}) {
  const base = createConsoleRecordPresentation({
    timestamp,
    level,
    method,
    data,
  })
  const ledgerSummary = summarizeLedgerConsoleFailure({
    data: data && typeof data === "object" && !Array.isArray(data) ? data : {},
    message: String(data?.message ?? ""),
  })
  if (!ledgerSummary) {
    return base
  }
  return {
    ...base,
    summary: ledgerSummary,
    fingerprint: JSON.stringify({
      level,
      method,
      summary: ledgerSummary,
      shutdownPhase: base.shutdownPresentation?.phase,
      phaseStatus: base.shutdownPresentation?.status,
    }),
  }
}
