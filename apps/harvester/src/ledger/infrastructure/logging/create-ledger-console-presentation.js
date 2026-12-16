/**
 * Ledger-owned console summaries for read-side accounting and synchronization failures.
 * The shared formatter is injected so generic logging infrastructure does not
 * depend on Ledger vocabulary or the Ledger bounded context.
 */

import { createConsoleRecordPresentation } from "../../../infrastructure/logging/create-console-record-presentation.js"

function summarizeLedgerAccountingFailure({ data, message } = {}) {
  const details = {}
  if (typeof data.symbol === "string") {
    details.symbol = data.symbol.slice(0, 16)
  }
  if (typeof data.errorCode === "string") {
    details.code = data.errorCode.slice(0, 64)
  }
  if (typeof data.execution?.id === "string") {
    details.executionId = data.execution.id.slice(0, 64)
  }
  if (Number.isSafeInteger(data.execution?.executedAt) && data.execution.executedAt >= 0) {
    details.executedAt = data.execution.executedAt
  }
  if (typeof data.execution?.tradeId === "string") {
    details.trade = data.execution.tradeId.slice(0, 32)
  }
  if (typeof data.execution?.side === "string") {
    details.side = data.execution.side.slice(0, 8)
  }
  if (typeof data.accountingFacts?.inventoryDebit === "string") {
    details.debit = data.accountingFacts.inventoryDebit.slice(0, 32)
  }
  if (typeof data.accountingFacts?.remainingInventory === "string") {
    details.remaining = data.accountingFacts.remainingInventory.slice(0, 32)
  }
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
