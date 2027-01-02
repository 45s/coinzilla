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
  "reasonCode",
  "errorMessage",
  "inventory",
  "accounting",
  "orderCount",
  "readiness",
  "symbols",
  "enabledSymbols",
  "enabledStrategies",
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

function readLprSellWaitToken({ value, pattern, maxLength } = {}) {
  if (typeof value !== "string" || value.length > maxLength || !pattern.test(value)) {
    return null
  }
  return value
}

function readLprSellWaitPrice(value) {
  return readLprSellWaitToken({
    value,
    pattern: /^(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/,
    maxLength: 16,
  })
}

function summarizeLprSellPriceBoundsWait({ data, message } = {}) {
  const {
    reason: decisionReason,
    explanation,
  } = data
  if (
    message !== "LPR_ORDER_TRACE reservation.sell_submission.deferred"
    || data.side !== "SELL"
    || data.status !== "DEFERRED"
  ) {
    return null
  }
  const symbol = readLprSellWaitToken({
    value: data.symbol,
    pattern: /^[A-Z0-9]{2,16}$/,
    maxLength: 16,
  })
  const reasonCode = readLprSellWaitToken({
    value: data.reasonCode,
    pattern: /^[A-Z0-9_]{1,48}$/,
    maxLength: 48,
  })
  if (!symbol || !reasonCode) {
    return null
  }
  const floor = readLprSellWaitPrice(data.profitabilityFloor) ?? "unavailable"
  const minPrice = readLprSellWaitPrice(data.minPrice)
  const maxPrice = readLprSellWaitPrice(data.maxPrice)
  const brokerBounds = minPrice && maxPrice
    ? `broker=[${minPrice},${maxPrice}]`
    : "broker bounds unavailable"
  const reasonDescriptions = {
    PROFITABLE_SELL_PRICE_OUTSIDE_BROKER_BOUNDS: `Required profitable SELL price ${floor} is outside exchange bounds ${minPrice ?? "unknown"} to ${maxPrice ?? "unknown"}.`,
    PROFITABILITY_FLOOR_ABOVE_MAX_PRICE: "The minimum profitable SELL price is above the exchange maximum price.",
    PRICE_BELOW_PROFITABILITY_FLOOR: "The SELL limit price is below the required profitability floor.",
    PRICE_ABOVE_EXCHANGE_MAX: "The required SELL price exceeds the exchange maximum price.",
    PRICE_FILTER_BLOCKED: "No profitable SELL price is available within the exchange price filters.",
  }
  let reason = reasonDescriptions[reasonCode] ??
    `SELL submission is deferred because ${reasonCode.replaceAll("_", " ").toLowerCase()}.`
  if (isSafeConsoleReason(decisionReason)) {
    reason = decisionReason
  }
  if (isSafeConsoleReason(explanation)) {
    reason = explanation
  }
  const details = addVisibleReason({
    details: {},
    reason,
  })
  return {
    message: `LPR SELL WAIT ${symbol}: ${reasonCode}; REASON=${details.REASON}; floor=${floor}; ${brokerBounds}`,
    details,
  }
}

function summarizeRecoverySellCancellation({ data, message } = {}) {
  const {
    reason: decisionReason,
    reasonCode: stableReasonCode,
    explanation,
  } = data
  if (message !== "Harvester recovery SELL cancellation requested" ||
      typeof data.symbol !== "string" ||
      (typeof decisionReason !== "string" &&
        typeof stableReasonCode !== "string" &&
        typeof explanation !== "string")) {
    return null
  }
  let reasonCode = null
  if (typeof stableReasonCode === "string") {
    reasonCode = stableReasonCode
  } else if (typeof decisionReason === "string" && /^[A-Z0-9_]{1,48}$/.test(decisionReason)) {
    reasonCode = decisionReason
  }
  const reasonDescriptions = {
    BUY_FILLED_RECALCULATE_RECOVERY_SELL: "BUY filled; recalculate recovery SELL.",
  }
  let reason = "Recovery SELL cancellation requested by the strategy lifecycle."
  if (reasonCode) {
    reason = reasonDescriptions[reasonCode] ??
      `Recovery SELL cancellation was requested because ${reasonCode.replaceAll("_", " ").toLowerCase()}.`
  }
  if (isSafeConsoleReason(decisionReason)) {
    reason = decisionReason
  }
  if (isSafeConsoleReason(explanation)) {
    reason = explanation
  }
  const details = {}
  if (reasonCode) {
    details.reasonCode = reasonCode
  }
  return {
    message: `recovery SELL cancellation requested: ${data.symbol}`,
    details: addVisibleReason({
      details,
      reason,
    }),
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
  const recoverySellCancellation = summarizeRecoverySellCancellation({
    data,
    message,
  })
  if (recoverySellCancellation) {
    return recoverySellCancellation
  }
  const lprSellPriceBoundsWait = summarizeLprSellPriceBoundsWait({
    data,
    message,
  })
  if (lprSellPriceBoundsWait) {
    return lprSellPriceBoundsWait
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

function isSafeConsoleReason(value) {
  return typeof value === "string" &&
    value.length > 0 &&
    value.length <= 512 &&
    /\s/.test(value) &&
    /^[A-Za-z0-9 _.,:;'()/%+=-]+$/.test(value) &&
    !/(api.?key|secret|access.?token|password|signature|authorization|cookie|credential|bearer)\s*[:=]\s*\S+|https?:\/\/|mongodb(?:\+srv)?:\/\//i.test(value)
}

function addVisibleReason({ details, reason } = {}) {
  if (isSafeConsoleReason(reason)) {
    details.REASON = reason.length > 100
      ? `${reason.slice(0, 97)}...`
      : reason
  }
  return details
}

function resolveConsoleDetailMaxLength(key) {
  if (key === "errorMessage") {
    return 72
  }
  if (key === "REASON") {
    return 160
  }
  return 100
}

function summarizeStandardConsoleData({ data, message } = {}) {
  const details = Object.fromEntries(
    CONSOLE_DETAIL_KEYS
      .filter((key) => data[key] !== undefined && data[key] !== null)
      .map((key) => {
        const value = data[key]
        if (typeof value === "string") {
          const maxLength = resolveConsoleDetailMaxLength(key)
          if (value.length > maxLength) {
            return [key, `${value.slice(0, maxLength - 3)}...`]
          }
        }
        if (Array.isArray(value)) {
          return [key, key === "enabledSymbols" || key === "enabledStrategies" ? value : value.slice(0, 3)]
        }
        return [key, value]
      }),
  )
  if (typeof data.reason === "string" &&
      data.reason !== data.reasonCode &&
      /^[A-Z0-9_]{1,80}$/.test(data.reason)) {
    details.reason = data.reason
  }
  return {
    message,
    details: addVisibleReason({
      details,
      reason: data.explanation ?? data.decisionReason ?? data.reason,
    }),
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
      details: addVisibleReason({
        details: {
          ...data,
          reason: undefined,
        },
        reason: data.explanation ?? data.reason,
      }),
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