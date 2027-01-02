const TRACE_PREFIX = "GRID_ORDER_TRACE "
const LOG_METHODS = Object.freeze([
  "trace", "debug", "info", "warn", "warning", "error", "success", "system",
])
const SAFE_FIELDS = new Set([
  "strategyId", "symbol", "settingsId", "stage", "outcome", "action",
  "reasonCode", "reason", "REASON", "explanation", "observedAt", "startedAt",
  "completedAt", "durationMs", "marketPriceTimestamp", "marketEventId",
  "currentPrice", "previousPrice", "minRangePrice", "maxRangePrice",
  "investmentLimit", "makerRate", "takerRate", "priceIncrement",
  "quantityIncrement", "pricePrecision", "quantityPrecision", "levels",
  "levelCount", "candidateCount", "candidatePrices", "candidatePrice",
  "candidateIndex", "orderIndex", "initialBuyLevels", "submittedOrders",
  "submittedOrderCount", "side", "type", "timeInForce", "price", "quantity",
  "orderId", "clientOrderId", "brokerOrderId", "acknowledged", "deferred",
  "rejected", "unknown", "brokerResultOk", "validationPassed",
  "validationReasonCode", "duplicate", "duplicateReason", "existingOrderId",
  "running", "stopped", "stopping", "submissionUnresolved", "ready",
  "tradingEnabled", "userDataReady", "userDataStopped", "shutdownRequested",
  "sharedEngineResultOk", "sharedEngineReasonCode", "sharedEngineAction",
  "sharedEngineReason",
  "marketIntakeStopped", "marketPaused", "activeOnly", "activeOrderCount",
  "pendingFilledOrderCount", "pendingFillReconciliationCount", "fillReconciliationPendingCount",
  "fillId", "fillQuantity", "accumulatedQuantity", "accumulatedQuoteQuantity",
  "executedQuantity", "executedQuoteQuantity",
  "quoteQuantity", "commission", "quoteCommission", "commissionAsset",
  "commissionStatus", "replacementPrice", "replacementQuantity",
  "errorName", "errorCode", "errorMessage", "errorStack",
  "brokerErrorCode", "brokerErrorMessage", "reasonText", "status",
  "orderTimestamp", "reconciled", "remainingOrderCount", "unresolvedOrderCount",
  "marketMetadataAvailable", "supportedOrderTypeCount", "thresholdMs",
  "elapsedMs", "levelConfigured", "levelPositionSize", "fillTimestamp",
  "flag", "logLevel",
  "fillReconciliationComplete", "submissionReconciliationComplete",
const SAFE_TEXT = /^[A-Za-z0-9 _.,:;='"()\/-]{1,512}$/
const SENSITIVE_VALUE = /(api.?key|secret|access.?token|password|signature|authorization|cookie|credential|bearer)\s*[:=]\s*\S+|https?:\/\/|mongodb(?:\+srv)?:\/\//i
const SENSITIVE_VALUE = /(api.?key|secret|access.?token|password|signature|authorization|cookie|credential|bearer)\s*[:=]\s*\S+|https?://|mongodb(?:\+srv)?:///i

function sanitizeString(value) {
  if (typeof value !== "string" || value.length === 0 || value.length > 512 ||
      SENSITIVE_VALUE.test(value)) {
  const sanitized = value.replace(/[^A-Za-z0-9 _.,:;='"()\/-]/g, "_")
  }
  const sanitized = value.replace(/[^A-Za-z0-9 _.,:;='"()\\/-]/g, "_")
  return SAFE_TEXT.test(sanitized) ? sanitized : undefined
}

function sanitizeScalar(value) {
  if (value === null || typeof value === "boolean") {
    return value
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : undefined
  }
  return sanitizeString(value)
}

function sanitizeCauseChain(error) {
  const chain = []
    .replace(/[^A-Za-z0-9 _.,:;='"()\/-]/g, "_")
  while (current && chain.length < 4 && typeof current === "object") {
    const item = {}
    const name = sanitizeString(current.name)
    const code = sanitizeString(current.code)
    const message = sanitizeString(current.message)
    if (name) { item.name = name }
    if (code) { item.code = code }
    if (message) { item.message = message }
    if (Object.keys(item).length > 0) { chain.push(item) }
    current = current.cause
  }
  return chain.length > 0 ? chain : undefined
}

function sanitizeErrorStack(error) {
  if (typeof error?.stack !== "string") { return undefined }
  const boundedStack = error.stack.split(/\r?\n/).slice(0, 6).join("; ")
    .replace(/[^A-Za-z0-9 _.,:;='"()\\/-]/g, "_")
    .slice(0, 512)
  return sanitizeString(boundedStack)
}

function sanitizeGridOrderTrace({ record, now }) {
  const sanitized = {
    message: record.message,
    observedAt: new Date(now()).toISOString(),
  }
  for (const [key, value] of Object.entries(record)) {
    if (key === "message" || key === "error" || key === "cause") {
      continue
    }
    if (!SAFE_FIELDS.has(key)) {
      continue
    }
    if (key === "candidatePrices" && Array.isArray(value)) {
      const prices = value.slice(0, 100)
        .map(sanitizeString)
        .filter((item) => item !== undefined)
      if (prices.length > 0) { sanitized[key] = prices }
      continue
    }
    const safe = sanitizeScalar(value)
    if (safe !== undefined) sanitized[key] = safe
  }
  const error = record.error ?? record.cause
  const causeChain = sanitizeCauseChain(error)
  if (causeChain) sanitized.causeChain = causeChain
  const errorStack = sanitizeErrorStack(error)
  if (errorStack) sanitized.errorStack = errorStack
  return sanitized
}

/**
 * Create a Grid-owned diagnostic facade. Grid trace records are opt-in,
 * sanitized, bounded, and always emitted at DEBUG; other log levels pass
 * through unchanged.
 */
export function createGridOrderTraceLogger({ logger, enabled = false, now = Date.now } = {}) {
  if (!logger || typeof logger !== "object") {
    return undefined
  }
  return Object.freeze(Object.fromEntries(LOG_METHODS.map((method) => [
    method,
    (...args) => {
      const record = args[0]
      if (method === "debug" &&
          typeof record?.message === "string" &&
          record.message.startsWith(TRACE_PREFIX)) {
        if (enabled !== true) return undefined
        try {
          return logger.debug?.(sanitizeGridOrderTrace({ record, now }))
        } catch {
          return undefined
        }
      }
      return logger[method]?.(...args)
    },
  ])))
}
