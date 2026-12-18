const MAX_TEXT_LENGTH = 128
const MAX_ITEMS = 10
const DECIMAL_FIELDS = new Set([
  "price", "quantity", "executedQuantity", "executedQuoteQuantity", "marketPrice",
  "targetPrice", "currentPrice", "minPrice", "expectedQuote", "expectedProfit",
  "profit", "profitPercent", "spent", "quoteNetCashFlow", "averageBuyPrice",
  "recoveryQuantity", "configuredLegacyQuantity", "legacyRemainingQuantity",
  "verifiedUnreservedLegacyQuantity", "recoveryCostBasis", "legacyAverageCost",
  "thirdAssetFeeQuoteValue", "cumulativeNetSellProceeds", "pendingBuyCommitment",
])

const SCALAR_FIELDS = new Set([
  "message", "stage", "symbol", "marketId", "side", "status", "type", "purpose",
  "price", "quantity", "executedQuantity", "executedQuoteQuantity", "clientOrderId",
  "brokerOrderId", "orderId", "strategyId", "positionId", "cycleId", "outcome",
  "reason", "reasonCode", "code", "name", "ok", "durable", "submitted", "deferred",
  "submittedOrders", "submittedOrdersCount", "durableIntentAttempted",
  "durableIntentCommitted", "registrationAttempted", "portfolioReaderAvailable",
  "canonicalPortfolioReaderAvailable", "portfolioStateShared", "marketPrice",
  "marketPaused", "reconciliationComplete", "strategyStopped", "buyAdmissionBlocked",
  "sellAdmissionBlocked", "recoveryMode", "terminalOrder", "waitingForTerminalState",
  "portfolioPositionCount", "canonicalPortfolioPositionCount", "activeOrderCount",
  "marketMetadataAvailable", "authorized", "allowed", "reservationStatus",
  "currentStatus", "newStatus", "priceSource", "submissionStatus", "targetPrice",
  "currentPrice", "minPrice", "expectedQuote", "expectedProfit", "profit",
  "profitPercent", "spent", "quoteNetCashFlow", "averageBuyPrice", "asset",
])

const OBJECT_FIELDS = {
  order: ["clientOrderId", "brokerOrderId", "symbol", "marketId", "side", "status", "type", "purpose", "price", "quantity", "executedQuantity", "executedQuoteQuantity"],
  pendingOrder: ["clientOrderId", "brokerOrderId", "symbol", "marketId", "side", "status", "type", "purpose", "price", "quantity", "executedQuantity"],
  ownership: ["strategyId", "positionId", "cycleId", "purpose", "clientOrderId", "brokerOrderId", "symbol", "marketId", "ownerId"],
  action: ["strategyId", "positionId", "cycleId", "symbol", "side", "purpose", "type", "price", "quantity", "clientOrderId", "outcome", "reason", "code"],
  ownedAction: ["strategyId", "positionId", "cycleId", "symbol", "side", "purpose", "type", "price", "quantity", "clientOrderId", "outcome", "reason", "code"],
  decision: ["outcome", "reason", "code", "side", "purpose", "symbol", "price", "quantity", "targetPrice", "currentPrice"],
  lifecycleDecision: ["outcome", "reason", "code", "side", "purpose", "symbol", "price", "quantity", "targetPrice", "currentPrice"],
  sellPlan: ["symbol", "side", "price", "quantity", "targetPrice", "minPrice", "expectedQuote", "expectedProfit", "profit", "profitPercent", "reason", "code", "outcome", "priceSource"],
  planInput: ["quantity", "spent", "quoteNetCashFlow", "averageBuyPrice", "currentPrice", "targetPrice", "minPrice", "expectedQuote", "expectedProfit", "profit", "profitPercent", "recoveryQuantity", "configuredLegacyQuantity", "legacyRemainingQuantity", "verifiedUnreservedLegacyQuantity", "recoveryCostBasis", "legacyAverageCost", "thirdAssetFeeQuoteValue", "cumulativeNetSellProceeds", "pendingBuyCommitment"],
  recoveryPosition: ["positionId", "asset", "quantity", "spent", "quoteNetCashFlow", "averageBuyPrice"],
  position: ["positionId", "asset", "quantity", "spent", "quoteNetCashFlow", "averageBuyPrice"],
  cycleState: ["status", "positionId", "cycleId", "sellOrderClientOrderId", "sellOrderBrokerOrderId", "profitabilityEligible"],
  authorization: ["allowed", "authorized", "reason", "code", "strategyId", "side", "purpose"],
  error: ["name", "code"],
  snapshot: ["marketId", "cycleState", "recoveryPosition", "activeOrderCount", "marketPaused", "reconciliationComplete", "strategyStopped", "buyAdmissionBlocked", "sellAdmissionBlocked"],
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function safeScalar(key, value) {
  if (value === null || typeof value === "boolean") {
    return value
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : undefined
  }
  if (typeof value !== "string") {
    return undefined
  }
  if (key === "message") {
    return /^LPR_ORDER_TRACE [A-Za-z0-9_.:-]{1,96}$/.test(value) ? value : undefined
  }
  if (DECIMAL_FIELDS.has(key)) {
    return value.length <= 64 && /^-?(?:0|[1-9][0-9]*)(?:\\.[0-9]+)?$/.test(value)
      ? value
      : undefined
  }
  if (key === "reason" || key === "reasonCode" || key === "code" || key === "name" || key === "outcome" || key === "status" || key === "side" || key === "purpose" || key === "type" || key === "stage") {
    return /^[A-Za-z0-9_.:-]{1,128}$/.test(value) ? value : undefined
  }
  if (key === "symbol" || key === "asset") {
    return /^[A-Z0-9]{1,32}$/.test(value) ? value : undefined
  }
  return value.length <= MAX_TEXT_LENGTH && /^[A-Za-z0-9_.:-]+$/.test(value)
    ? value
    : undefined
}

function pickFields(value, fields) {
  if (!isRecord(value)) {
    return undefined
  }
  const result = {}
  for (const field of fields) {
    if (Object.hasOwn(value, field)) {
      const safe = safeScalar(field, value[field])
      if (safe !== undefined) {
        result[field] = safe
      }
    }
  }
  return Object.keys(result).length > 0 ? result : undefined
}

function sanitizeErrors(errors) {
  if (!Array.isArray(errors)) {
    return undefined
  }
  return errors.slice(0, MAX_ITEMS).map((error) => pickFields(error, ["name", "code"])).filter(Boolean)
}

function sanitizeResult(result) {
  if (!isRecord(result)) {
    return undefined
  }
  const sanitized = {}
  if (typeof result.ok === "boolean") {
    sanitized.ok = result.ok
  }
  const errors = sanitizeErrors(result.errors)
  if (errors?.length) {
    sanitized.errors = errors
  }
  if (isRecord(result.data)) {
    const data = pickFields(result.data, ["durable", "deferred", "submitted", "reason", "outcome", "status"])
    if (data) {
      sanitized.data = data
    }
    if (Array.isArray(result.data.submittedOrders)) {
      sanitized.submittedOrdersCount = result.data.submittedOrders.length
    }
  }
  return sanitized
}

/**
 * Return a bounded, allowlisted diagnostic record without retaining arbitrary
 * order, ownership, result, or broker objects.
 *
 * @param {object} record - Candidate structured diagnostic record.
 * @returns {object} Safe structured diagnostic fields.
 */
export function sanitizeOrderDiagnosticRecord(record = {}) {
  if (!isRecord(record)) {
    return {}
  }
  const sanitized = {}
  for (const [key, value] of Object.entries(record)) {
    if (SCALAR_FIELDS.has(key)) {
      const safe = safeScalar(key, value)
      if (safe !== undefined) {
        sanitized[key] = safe
      }
      continue
    }
    if (OBJECT_FIELDS[key]) {
      const safe = pickFields(value, OBJECT_FIELDS[key])
      if (safe) {
        sanitized[key] = safe
      }
      continue
    }
    if (key === "result") {
      const safe = sanitizeResult(value)
      if (safe) {
        sanitized.result = safe
      }
      continue
    }
    if (key === "errors") {
      const safe = sanitizeErrors(value)
      if (safe?.length) {
        sanitized.errors = safe
      }
      continue
    }
    if (key === "errorCodes" && Array.isArray(value)) {
      sanitized.errorCodes = value.slice(0, MAX_ITEMS)
        .filter((item) => typeof item === "string" && /^[A-Za-z0-9_.:-]{1,128}$/.test(item))
      continue
    }
    if (key === "activeOrders" && Array.isArray(value)) {
      sanitized.activeOrders = value.slice(0, MAX_ITEMS)
        .map((order) => pickFields(order, OBJECT_FIELDS.order))
        .filter(Boolean)
      sanitized.activeOrderCount = value.length
      continue
    }
    if (key === "planInputSummary" && isRecord(value)) {
      const safe = pickFields(value, OBJECT_FIELDS.planInput)
      if (safe) {
        sanitized.planInputSummary = safe
      }
    }
  }
  return sanitized
}
