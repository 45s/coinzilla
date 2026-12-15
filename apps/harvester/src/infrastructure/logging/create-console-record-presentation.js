import { createShutdownPhaseConsolePresentation } from "./create-shutdown-phase-console-presentation.js"
import { resolveHarvesterErrorDiagnostic } from "./harvester-error-catalog.js"

const ORDER_HISTORY_FAILURE_DETAIL_LIMITS = Object.freeze({
  field: 64,
  symbol: 16,
  clientOrderId: 48,
  errorCode: 64,
})

const CONSOLE_DETAIL_KEYS = Object.freeze([
  "diagnosticId",
  "stage",
  "operatorAction",
  "correlationId",
  "interactionType",
  "action",
  "symbol",
  "sourceFilterTypes",
  "operation",
  "stage",
  "failureClassification",
  "errorCode",
  "errorName",
  "applicationOperationInvoked",
  "applicationOperationCompleted",
  "stateChanged",
  "durationMs",
  "reason",
  "errorMessage",
  "inventory",
  "accounting",
  "orderCount",
  "readiness",
  "symbols",
  "enabledSymbols",
  "side",
  "price",
  "quantity",
  "phase",
  "auditStatus",
  "balanceCount",
  "assetCount",
  "strategyMode",
  "broker",
])

function summarizeOrderHistoryProjectionFailure({ data, message } = {}) {
  const details = {}
  for (const [key, maxLength] of Object.entries(ORDER_HISTORY_FAILURE_DETAIL_LIMITS)) {
    const value = data[key]
    if (typeof value !== "string" || value.trim() === "") {
      continue
    }
    if (value.length > maxLength) {
      details[key] = `${value.slice(0, maxLength - 3)}...`
      continue
    }
    details[key] = value
  }
  return {
    message,
    details,
  }
}

function summarizeLedgerAccountingFailure({ data, message } = {}) {
  const details = {}
  if (typeof data.symbol === "string") {
    details.symbol = data.symbol.slice(0, 16)
  }
  if (typeof data.errorCode === "string") {
    details.code = data.errorCode.slice(0, 64)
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
  const cause = Array.isArray(causeChain) ? causeChain[1] : null
  const name = typeof cause?.name === "string" ? cause.name : errorName
  const code = typeof cause?.code === "string" || Number.isSafeInteger(cause?.code)
    ? cause.code
    : null
  if (typeof name !== "string") {
    return undefined
  }
  return code === null
    ? name.slice(0, 64)
    : `${name.slice(0, 48)}/${code}`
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
  const synchronizationMessages = [
    "Ledger history synchronization failed",
    "Ledger history synchronization failed unexpectedly",
    "Ledger history synchronization partially completed",
    "Ledger history synchronization progress could not be persisted",
  ]
  if (synchronizationMessages.includes(message)) {
    return summarizeLedgerHistorySynchronizationFailure({
      data,
      message,
    })
  }
  return null
}

function summarizeCataloguedFailure({ data } = {}) {
  let nativeCauseCode
  if (data.harvesterErrorCode) {
    if (data.errorCode !== data.harvesterErrorCode) {
      nativeCauseCode = data.errorCode
    }
  } else if (data.causeCode !== data.errorCode) {
    nativeCauseCode = data.causeCode
  }
  const messageAlreadyIdentifiesNativeCode = typeof data.errorMessage === "string" &&
    data.errorMessage.startsWith(`${nativeCauseCode}:`)
  const causeMessage = messageAlreadyIdentifiesNativeCode
    ? data.errorMessage
    : [
      nativeCauseCode,
      data.errorMessage,
    ].filter((value) => typeof value === "string" && value.length > 0).join(": ")
  const sourceFilterTypes = Array.isArray(data.sourceFilterTypes)
    ? data.sourceFilterTypes.filter((value) => typeof value === "string" && value.length > 0)
    : []
  const errorMessage = sourceFilterTypes.length > 0
    ? `${causeMessage}; source filters: ${sourceFilterTypes.join(", ")}`
    : causeMessage
  const diagnostic = resolveHarvesterErrorDiagnostic({
    errorCode: data.harvesterErrorCode ?? data.errorCode,
    stage: data.errorStage ?? data.stage,
    errorMessage,
  })
  if (!diagnostic) {
    return null
  }
  return {
    message: diagnostic.title,
    diagnostic,
    details: {
      diagnosticId: diagnostic.diagnosticId,
      stage: diagnostic.stage,
      cause: diagnostic.cause,
      action: diagnostic.operatorAction,
    },
  }
}

function summarizeConsoleData({ data, shutdownPresentation } = {}) {
  if (shutdownPresentation) {
    return {
      message: shutdownPresentation.message,
      details: {},
    }
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    return { message: String(data ?? "") }
  }

  const message = String(data.message ?? "Harvester event")
    .replace(/[\r\n]+/g, " ")
  if (message === "Order history projection failed") {
    return summarizeOrderHistoryProjectionFailure({
      data,
      message,
    })
  }
  if (
    message === "Harvester recovery SELL cancellation requested"
    && typeof data.symbol === "string"
    && typeof data.reason === "string"
  ) {
    return {
      message: `recovery SELL cancellation requested: ${data.symbol}, reason ${data.reason}`,
      details: {},
    }
  }
  const ledgerFailure = summarizeLedgerConsoleFailure({
    data,
    message,
  })
  if (ledgerFailure) {
    return ledgerFailure
  }
  const cataloguedFailure = summarizeCataloguedFailure({ data })
  if (cataloguedFailure) {
    return cataloguedFailure
  }
  return summarizeStandardConsoleData({
    data,
    message,
  })
}

function summarizeStandardConsoleData({ data, message } = {}) {
  const details = Object.fromEntries(
    CONSOLE_DETAIL_KEYS
      .filter((key) => data[key] !== undefined && data[key] !== null)
      .map((key) => {
        const value = data[key]
        if (typeof value === "string") {
          const maxLength = key === "errorMessage" ? 72 : 100
          if (value.length > maxLength) {
            return [key, `${value.slice(0, maxLength - 3)}...`]
          }
        }
        if (Array.isArray(value)) {
          return [key, key === "enabledSymbols" ? value : value.slice(0, 3)]
        }
        return [key, value]
      }),
  )
  return {
    message,
    details,
  }
}

export function createConsoleRecordPresentation({ timestamp, level, method, data } = {}) {
  const isOrderLifecycle = data?.orderLifecycle === true
  const shutdownPresentation = createShutdownPhaseConsolePresentation({
    timestamp,
    data,
  })
  const summary = isOrderLifecycle
    ? {
      message: "Order lifecycle",
      details: data,
    }
    : summarizeConsoleData({
      data,
      shutdownPresentation,
    })
  const fingerprint = JSON.stringify({
    level,
    method,
    summary,
    shutdownPhase: shutdownPresentation?.phase,
    phaseStatus: shutdownPresentation?.status,
  })

  return {
    isOrderLifecycle,
    shutdownPresentation,
    summary,
    fingerprint,
  }
}