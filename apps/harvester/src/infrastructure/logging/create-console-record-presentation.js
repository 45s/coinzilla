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

function summarizeSafeCauseChain(value) {
  if (!Array.isArray(value)) {
    return undefined
  }
  return value.slice(0, 3).map((cause) => ({
    name: typeof cause?.name === "string" ? cause.name.slice(0, 64) : "Error",
    code: typeof cause?.code === "string" || Number.isSafeInteger(cause?.code)
      ? cause.code
      : null,
  }))
}

function summarizeLedgerAccountingFailure({ data, message } = {}) {
  const details = {}
  for (const field of ["symbol", "errorCode", "errorName"]) {
    if (typeof data[field] === "string") {
      details[field] = data[field].slice(0, 100)
    }
  }
  if (data.execution && typeof data.execution === "object") {
    const execution = {}
    for (const field of ["id", "tradeId", "side"]) {
      if (typeof data.execution[field] === "string") {
        execution[field] = data.execution[field].slice(0, 200)
      }
    }
    if (Number.isSafeInteger(data.execution.executedAt)) {
      execution.executedAt = data.execution.executedAt
    }
    details.execution = execution
  }
  if (data.accountingFacts && typeof data.accountingFacts === "object") {
    const accountingFacts = {}
    for (const field of ["inventoryDebit", "remainingInventory", "quoteValue"]) {
      if (typeof data.accountingFacts[field] === "string") {
        accountingFacts[field] = data.accountingFacts[field].slice(0, 128)
      }
    }
    details.accountingFacts = accountingFacts
  }
  const causeChain = summarizeSafeCauseChain(data.causeChain)
  if (causeChain !== undefined) {
    details.causeChain = causeChain
  }
  return { message, details }
}

function summarizeLedgerHistorySynchronizationFailure({ data, message } = {}) {
  const details = {}
  for (const field of [
    "status",
    "currentMarket",
    "lastPersistedTradeId",
    "errorCode",
    "errorName",
  ]) {
    if (typeof data[field] === "string") {
      details[field] = data[field].slice(0, 200)
    }
  }
  for (const field of ["durationMs", "lastExecutedAt"]) {
    if (Number.isSafeInteger(data[field]) && data[field] >= 0) {
      details[field] = data[field]
    }
  }
  for (const field of ["marketsAttempted", "marketsQueried", "marketsFailed"]) {
    if (Array.isArray(data[field])) {
      details[field] = data[field]
        .filter((symbol) => typeof symbol === "string")
        .slice(0, 3)
        .map((symbol) => symbol.slice(0, 16))
    }
  }
  const causeChain = summarizeSafeCauseChain(data.causeChain)
  if (causeChain !== undefined) {
    details.causeChain = causeChain
  }
  return { message, details }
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
  if (message === "Ledger market accounting projection is unavailable") {
    return summarizeLedgerAccountingFailure({ data, message })
  }
  if (
    message === "Ledger history synchronization failed"
    || message === "Ledger history synchronization partially completed"
  ) {
    return summarizeLedgerHistorySynchronizationFailure({ data, message })
  }
  const cataloguedFailure = summarizeCataloguedFailure({ data })
  if (cataloguedFailure) {
    return cataloguedFailure
  }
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