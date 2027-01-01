import { CanonicalOrder } from "@coinzilla/entities"

const MAX_TEXT_LENGTH = 512
const MAX_ITEMS = 10

const DECIMAL_FIELDS = new Set([
  "price", "quantity", "executedQuantity", "executedQuoteQuantity", "marketPrice", "timestamp", "sequence",
  "priceIncrement", "resolvedPrice", "maxPrice", "observedAt", "originalPrice", "profitabilityFloor",
  "targetPrice", "currentPrice", "minPrice", "expectedQuote", "expectedProfit",
  "profit", "profitPercent", "notional", "spent", "quoteNetCashFlow", "averageBuyPrice",
  "recoveryQuantity", "configuredLegacyQuantity", "legacyRemainingQuantity",
  "verifiedUnreservedLegacyQuantity", "recoveryCostBasis", "legacyAverageCost",
  "thirdAssetFeeQuoteValue", "cumulativeNetSellProceeds", "pendingBuyCommitment",
  "minProfit", "gridStep", "priceStep", "priceStepPercent", "orderQuantity", "investmentLimit", "makerRate", "takerRate", "gridQuoteSizingAmount",
  "quoteFeeRate", "quoteCommitment", "buyQuoteCommitment", "feeReserve", "baseFeeRate",
  "lastBuyPrice", "keepQuantity", "configuredQuantity",
  "quantityStepSize", "minimumQuantity", "minimumNotional", "minimumPrice",
  "maximumPrice", "maximumQuantity", "maximumNotional", "minQty", "minNotional",
  "tickSize", "stepSize", "amount", "plannedPrice", "commission",
  "commissionQuoteValue", "feeQuantity", "feeQuoteValue",
])

const ENUM_FIELDS = new Set([
  "reasonCode", "policyReasonCode", "sellEligibilityReasonCode", "code", "name", "outcome", "status", "side", "purpose",
  "type", "stage", "decision", "kind", "branch", "source",
])

const TEXT_FIELDS = new Set([
  "reason", "policyReason", "explanation", "sellEligibilityReason",
  "buyAdmissionBlockedReason", "sellAdmissionBlockedReason", "sellEligibilityReasonCode",
  "failedGates", "sellEligibilityFailedGates",
])

const SCALAR_FIELDS = new Set([
  "message", "stage", "symbol", "marketId", "marketEventId", "side", "status", "type", "purpose",
  "priceIncrement", "resolvedPrice", "dynamicPriceConstraintPresent", "maxPrice", "source", "explanation",
  "originalPrice", "profitabilityFloor",
  "price", "quantity", "executedQuantity", "executedQuoteQuantity", "clientOrderId",
  "brokerOrderId", "orderId", "strategyId", "positionId", "cycleId", "outcome",
  "reason", "reasonCode", "policyReason", "policyReasonCode", "code", "name", "ok", "durable", "submitted", "deferred",
  "submittedOrders", "submittedOrdersCount", "branch", "durableIntentAttempted",
  "durableIntentCommitted", "registrationAttempted", "portfolioReaderAvailable",
  "canonicalPortfolioReaderAvailable", "portfolioStateShared",
  "marketPaused", "reconciliationComplete", "strategyStopped", "buyAdmissionBlocked",
  "openOrdersReconciled", "blockingOpenOrdersPresent", "marketPriceFresh",
  "requiresReconciliation", "safetyHaltRequired", "accountingFailed",
  "sellAdmissionBlocked", "recoveryMode", "terminalOrder", "waitingForTerminalState",
  "portfolioPositionCount", "canonicalPortfolioPositionCount", "activeOrderCount",
  "activeOrdersValid", "tradingRulesValid", "tradingRuleCount",
  "supportedOrderTypesValid", "supportedOrderTypeCount",
  "marketMetadataAvailable", "authorized", "allowed", "reservationStatus",
  "currentStatus", "newStatus", "priceSource", "submissionStatus", "targetPrice",
  "currentPrice", "minPrice", "expectedQuote", "expectedProfit", "profit",
  "profitPercent", "spent", "quoteNetCashFlow", "averageBuyPrice", "asset", "decision",
  "registered", "activeSellCount", "failed", "allowTerminalPartialFill",
  "accountSnapshotRefreshed", "hasAccountRefresh", "hasSellPlanner", "sellEligibility",
  "acknowledgedClientOrderId", "hasBlockingActiveOrders",
  "partiallyFilledRecoveryBuyCount", "cycleAccumulating", "strategyRunning",
  "sellAdmissionOpen", "marketUnpaused", "recoveryInventoryPresent",
  "submittedOrderCount", "retryable", "terminal", "partial", "unknownOutcome", "definitive",
  "cumulativeNetSellProceeds", "pendingBuyCommitment", "lastBuyPrice", "quoteFeeRate", "quoteCommitment", "buyQuoteCommitment", "feeReserve", "notional", "makerRate", "takerRate", "baseFeeRate", "thirdAssetFeeQuoteValue",
  "recoveryInventoryValidationFailed", "sellEligibilityReason",
  "buyAdmissionBlockedReason", "sellAdmissionBlockedReason",
])

const OBJECT_FIELDS = {
  marketPrice: ["symbol", "price", "timestamp", "sequence", "source", "eventId"],
  bounds: ["status", "side", "minPrice", "maxPrice", "observedAt", "source"],
  pairConfig: [
    "minProfit", "orderQuantity", "sellQuantity", "priceStepPercent", "investmentLimit",
    "makerRate", "takerRate", "fees", "keepQuantity", "externalOrdersPolicy",
    "externalOrdersPolicyConfigured", "enableVolatilityProtection",
  ],
  fees: ["makerRate", "takerRate"],
  legacyPosition: ["invested", "quantity"],
  marketMetadata: [
    "symbol", "marketId", "orderType", "baseAssetId", "quoteAssetId",
    "tickSize", "stepSize", "minQty", "minNotional",
  ],
  sellDecision: ["outcome", "reasonCode", "code", "side", "purpose", "reason", "explanation"],
  buyDecision: ["outcome", "reasonCode", "code", "side", "purpose", "reason", "explanation"],
  buyDisposition: [
    "status", "reason", "configuredQuantity", "quantityStepSize", "price",
    "quantity", "notional", "minimumQuantity", "minimumNotional", "minimumPrice",
    "maximumPrice", "maximumQuantity", "maximumNotional", "quoteFeeRate",
    "quoteCommitment", "buyQuoteCommitment", "investmentLimit",
  ],
  authorizationSummary: ["ok", "allowed", "reasonCode", "reason", "explanation"],
  submissionSummary: ["ok", "submitted", "deferred", "reasonCode", "reason", "explanation", "submittedOrderCount"],
  orderIntent: ["side", "type", "quantity", "notional", "plannedPrice", "price", "quoteFeeRate", "quoteCommitment", "clientOrderId"],
  plan: ["price", "quantity", "notional", "minProfit", "quoteFeeRate", "quoteCommitment", "expectedQuote", "expectedProfit", "profit", "profitPercent"],
  classification: ["kind", "reasonCode", "executedQuantity"],
  gates: [
    "hasBlockingActiveOrders", "partiallyFilledRecoveryBuyCount", "cycleAccumulating",
    "marketPaused", "marketUnpaused", "reconciliationComplete", "strategyStopped",
    "buyAdmissionBlocked", "buyAdmissionOpen", "sellAdmissionBlocked", "sellAdmissionOpen",
    "stopStateStatus", "recoveryInventoryPresent", "recoveryInventoryValidationFailed",
    "activeOrdersValid", "activeOrderCount",
  ],
  order: [
    "clientOrderId", "brokerOrderId", "symbol", "marketId", "side", "status",
    "invalidEntry", "entryType", "type", "purpose", "strategyId", "positionId", "cycleId", "price", "quantity",
    "executedQuantity", "executedQuoteQuantity",
  ],
  pendingOrder: [
    "clientOrderId", "brokerOrderId", "symbol", "marketId", "side", "status",
    "type", "purpose", "price", "quantity", "executedQuantity",
  ],
  ownership: [
    "strategyId", "positionId", "cycleId", "purpose", "clientOrderId",
    "brokerOrderId", "symbol", "marketId", "ownerId",
  ],
  action: [
    "strategyId", "positionId", "cycleId", "symbol", "side", "purpose", "type",
    "price", "plannedPrice", "quantity", "notional", "quoteFeeRate", "quoteCommitment",
    "clientOrderId", "outcome", "reason", "code",
  ],
  ownedAction: [
    "strategyId", "positionId", "cycleId", "symbol", "side", "purpose", "type",
    "price", "quantity", "notional", "quoteFeeRate", "quoteCommitment",
    "clientOrderId", "outcome", "reason", "code",
  ],
  decision: [
    "outcome", "reason", "reasonCode", "explanation", "code", "side", "purpose", "symbol", "price",
    "quantity", "notional", "quoteFeeRate", "quoteCommitment", "buyQuoteCommitment", "targetPrice", "currentPrice",
  ],
  lifecycleDecision: [
    "outcome", "reason", "reasonCode", "explanation", "code", "side", "purpose", "symbol", "price",
    "quantity", "notional", "quoteFeeRate", "quoteCommitment", "buyQuoteCommitment", "targetPrice", "currentPrice",
  ],
  previousDecision: [
    "outcome", "reason", "reasonCode", "explanation", "code", "side", "purpose", "symbol", "price",
    "quantity", "notional", "quoteFeeRate", "quoteCommitment", "buyQuoteCommitment", "targetPrice", "currentPrice",
  ],
  sellPlan: [
    "symbol", "side", "price", "quantity", "targetPrice", "minPrice", "quoteFeeRate", "baseFeeRate", "thirdAssetFeeQuoteValue",
    "expectedQuote", "expectedProfit", "profit", "profitPercent", "reason",
    "code", "outcome", "priceSource", "minProfit", "plannedPrice", "quoteFeeRate", "baseFeeRate", "thirdAssetFeeQuoteValue",
  ],
  planInput: [
    "quantity", "spent", "quoteNetCashFlow", "averageBuyPrice", "currentPrice",
    "targetPrice", "minPrice", "expectedQuote", "expectedProfit", "profit",
    "profitPercent", "recoveryQuantity", "configuredLegacyQuantity",
    "legacyRemainingQuantity", "verifiedUnreservedLegacyQuantity",
    "recoveryCostBasis", "legacyAverageCost", "thirdAssetFeeQuoteValue", "notional", "quoteFeeRate",
    "quoteCommitment", "buyQuoteCommitment", "cumulativeNetSellProceeds", "pendingBuyCommitment",
  ],
  recoveryPosition: [
    "positionId", "asset", "quantity", "spent", "quoteNetCashFlow", "averageBuyPrice",
  ],
  position: [
    "positionId", "asset", "quantity", "spent", "quoteNetCashFlow", "averageBuyPrice",
  ],
  cycleState: [
    "status", "positionId", "cycleId", "sellOrderClientOrderId",
    "sellOrderBrokerOrderId", "profitabilityEligible",
  ],
  authorization: [
    "allowed", "authorized", "reason", "reasonCode", "explanation", "code", "strategyId", "side", "purpose",
  ],
  error: ["name", "code"],
  readiness: [
    "strategyStopped", "buyAdmissionBlocked", "sellAdmissionBlocked", "marketPaused",
    "reconciliationComplete", "openOrdersReconciled", "blockingOpenOrdersPresent",
    "marketPriceFresh", "requiresReconciliation", "safetyHaltRequired", "accountingFailed",
    "reconciliationBlockers", "readinessBlockers", "buyAdmissionBlockedReason",
    "sellAdmissionBlockedReason",
  ],
  stopState: ["status", "reasonCode", "reason", "explanation"],
  stopDecision: ["outcome", "reasonCode", "reason", "explanation", "code"],
  tradingRule: ["invalidEntry", "entryType", "type", "status", "amount"],
  snapshot: [
    "marketId", "cycleState", "recoveryPosition", "activeOrderCount",
    "marketPaused", "reconciliationComplete", "strategyStopped",
    "buyAdmissionBlocked", "sellAdmissionBlocked",
  ],
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function isSafeToken(value) {
  return typeof value === "string" && /^[A-Za-z0-9_.:-]{1,128}$/.test(value)
}

function isSafeDecimal(value) {
  return value.length <= 64 && /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/.test(value)
}

function isSafeTraceMessage(value) {
  return /^LPR_ORDER_TRACE [A-Za-z0-9_.:-]{1,96}$/.test(value)
}

function isSafeSymbol(value) {
  return /^[A-Z0-9]{1,32}$/.test(value)
}

const REASON_TOKEN_FIELDS = new Set([
  "reason",
  "sellEligibilityReason",
  "sellEligibilityReasonCode",
  "buyAdmissionBlockedReason",
  "sellAdmissionBlockedReason",
])

function isSafeDiagnosticString({ key, value, allowInvalidDecimal }) {
  if (key === "message") {
    return isSafeTraceMessage(value)
  }
  if (TEXT_FIELDS.has(key)) {
    return isSafeDiagnosticText(value) ||
      (REASON_TOKEN_FIELDS.has(key) && isSafeToken(value))
  }
  if (DECIMAL_FIELDS.has(key)) {
    return isSafeDecimal(value) ||
      (allowInvalidDecimal && (isSafeToken(value) || isSafeDiagnosticText(value)))
  }
  if (ENUM_FIELDS.has(key)) {
    return isSafeToken(value)
  }
  if (key === "symbol" || key === "asset") {
    return isSafeSymbol(value)
  }
  return isSafeToken(value)
}

function safeStringValue({ key, value, allowInvalidDecimal = false }) {
  return isSafeDiagnosticString({
    key,
    value,
    allowInvalidDecimal,
  }) ? value : undefined
}

function isSafeDiagnosticText(value) {
  return typeof value === "string" &&
    value.length > 0 &&
    value.length <= MAX_TEXT_LENGTH &&
    /\s/.test(value) &&
    /^[A-Za-z0-9 _.,:;='"()/-]+$/.test(value) &&
    !/(api.?key|secret|access.?token|password|signature|authorization|cookie|credential|bearer)\s*[:=]\s*\S+|https?:\/\/|mongodb(?:\+srv)?:\/\//i.test(value)
}
function isSafeDiagnosticStack(value) {
  return typeof value === "string" &&
    value.length > 0 &&
    value.length <= 2048 &&
    /^[A-Za-z0-9 _.,:;'"()/\\<>@+\-\n]+$/.test(value) &&
    !/(api.?key|secret|token|password|signature|authorization|cookie|credential|bearer|https?:\/\/|mongodb(?:\+srv)?:\/\/)/i.test(value)
}

function safeScalar({ key, value, allowInvalidDecimal = false }) {
  if (value === null || typeof value === "boolean") {
    return value
  }
  if (typeof value === "number") {
    if (Number.isFinite(value)) {
      return value
    }
    if (allowInvalidDecimal && DECIMAL_FIELDS.has(key) &&
        (isSafeToken(String(value)) || isSafeDiagnosticText(String(value)))) {
      return String(value)
    }
    return undefined
  }
  if (typeof value !== "string" || value.length > MAX_TEXT_LENGTH) {
    return undefined
  }
  return safeStringValue({
    key,
    value,
    allowInvalidDecimal,
  })
}

function createCanonicalOrderDiagnostic({ order } = {}) {
  return {
    clientOrderId: order.clientOrderId,
    brokerOrderId: order.brokerOrderId,
    symbol: order.market?.symbol,
    marketId: order.market?.id,
    side: order.side,
    status: order.status,
    type: order.type,
    price: order.limitPrice?.amount,
    quantity: order.originalQuantity?.amount,
    executedQuantity: order.executedQuantity?.amount,
  }
}

function pickFields({ value, fields, allowInvalidDecimal = false }) {
  const source = value instanceof CanonicalOrder
    ? createCanonicalOrderDiagnostic({ order: value })
    : value
  if (!isRecord(source)) {
    return undefined
  }
  const result = {}
  for (const field of fields) {
    if (!Object.hasOwn(source, field)) {
      continue
    }
    const safe = safeScalar({
      key: field,
      value: source[field],
      allowInvalidDecimal,
    })
    if (safe !== undefined) {
      result[field] = safe
    }
  }
  return Object.keys(result).length > 0 ? result : undefined
}

function sanitizeErrors({ errors }) {
  if (!Array.isArray(errors)) {
    return undefined
  }
  return errors.slice(0, MAX_ITEMS)
    .map((error) => pickFields({
      value: error,
      fields: OBJECT_FIELDS.error,
    }))
    .filter(Boolean)
}

function sanitizeResult({ result }) {
  if (!isRecord(result)) {
    return undefined
  }
  const sanitized = {}
  if (typeof result.ok === "boolean") {
    sanitized.ok = result.ok
  }
  const errors = sanitizeErrors({
    errors: result.errors,
  })
  if (errors?.length) {
    sanitized.errors = errors
  }
  const data = pickFields({
    value: result.data,
    fields: [
      "durable", "deferred", "submitted", "submittedOrderCount",
      "reason", "reasonCode", "outcome", "status",
    ],
  })
  if (data) {
    sanitized.data = data
  }
  if (Array.isArray(result.data?.submittedOrders)) {
    sanitized.submittedOrdersCount = result.data.submittedOrders.length
  }
  return sanitized
}

function createSafeFailureSummary({ failure } = {}) {
  if (!isRecord(failure)) {
    return undefined
  }
  const summary = {}
  for (const field of ["name", "code"]) {
    const safe = safeScalar({
      key: field,
      value: failure[field],
    })
    if (safe !== undefined) {
      summary[field] = safe
    }
  }
  if (typeof failure.message === "string" && isSafeDiagnosticText(failure.message)) {
    summary.message = failure.message
  }
  if (typeof failure.stack === "string" && isSafeDiagnosticStack(failure.stack)) {
    summary.stack = failure.stack.split("\n").slice(0, 8).join(" | ")
  }
  return Object.keys(summary).length > 0 ? summary : undefined
}

function sanitizeFailureFields({ value } = {}) {
  const sanitized = createSafeFailureSummary({
    failure: value,
  })
  if (!sanitized) {
    return undefined
  }
  if (isRecord(value.cause)) {
    const cause = createSafeFailureSummary({
      failure: value.cause,
    })
    if (cause) {
      sanitized.cause = cause
    }
  }
  return sanitized
}

function sanitizeTradingRules({ rules, allowInvalidDecimal = false } = {}) {
  const { constraints: normalizedConstraints, constraintCount } = rules ?? {}
  let constraints
  if (Array.isArray(rules)) {
    constraints = rules
  } else if (Array.isArray(normalizedConstraints)) {
    constraints = normalizedConstraints
  } else {
    return undefined
  }
  return {
    constraints: constraints.slice(0, MAX_ITEMS)
      .map((rule) => pickFields({
        value: rule,
        fields: OBJECT_FIELDS.tradingRule,
        allowInvalidDecimal,
      }))
      .filter(Boolean),
    constraintCount: Number.isInteger(constraintCount)
      ? constraintCount
      : constraints.length,
  }
}

function sanitizeErrorCodes({ value }) {
  if (!Array.isArray(value)) {
    return undefined
  }
  return value.slice(0, MAX_ITEMS).filter(isSafeToken)
}

function sanitizeActiveOrders({ orders }) {
  const { activeOrders: normalizedActiveOrders, activeOrderCount } = orders ?? {}
  let activeOrders
  if (Array.isArray(orders)) {
    activeOrders = orders
  } else if (Array.isArray(normalizedActiveOrders)) {
    activeOrders = normalizedActiveOrders
  } else {
    return undefined
  }
  return {
    activeOrders: activeOrders.slice(0, MAX_ITEMS)
      .map((order) => pickFields({
        value: order,
        fields: OBJECT_FIELDS.order,
      }))
      .filter(Boolean),
    activeOrderCount: Number.isInteger(activeOrderCount)
      ? activeOrderCount
      : activeOrders.length,
  }
}

function sanitizeScalarEntry({ key, value, allowInvalidDecimal = false }) {
  const safe = safeScalar({
    key,
    value,
    allowInvalidDecimal,
  })
  return safe === undefined ? [] : [[key, safe]]
}

function sanitizeObjectEntry({ key, value, fields, allowInvalidDecimal = false }) {
  if (value === null) {
    return [[key, null]]
  }
  const safe = pickFields({
    value,
    fields,
    allowInvalidDecimal,
  })
  if (key === "readiness" && isRecord(value)) {
    const reconciliationBlockers = sanitizeReadinessBlockerArray({
      value: value.reconciliationBlockers,
    })
    const readinessBlockers = sanitizeReadinessBlockerArray({
      value: value.readinessBlockers,
    })
    if (reconciliationBlockers) {
      safe.reconciliationBlockers = reconciliationBlockers
    }
    if (readinessBlockers) {
      safe.readinessBlockers = readinessBlockers
    }
  }
  return safe ? [[key, safe]] : []
}

function sanitizeSafeTokenArray({ value } = {}) {
  if (!Array.isArray(value)) {
    return undefined
  }
  const safe = value
    .slice(0, MAX_ITEMS)
    .filter((item) => isSafeToken(item))
  return safe.length ? safe : undefined
}

function sanitizeReadinessBlockerArray({ value } = {}) {
  if (!Array.isArray(value)) {
    return undefined
  }
  return value
    .slice(0, MAX_ITEMS)
    .filter((item) => isSafeToken(item))
}

function sanitizeFailureOrResultEntry({ key, value }) {
  if (key === "failure") {
    const safe = sanitizeFailureFields({ value })
    return safe ? [[key, safe]] : []
  }
  if (key === "result") {
    const safe = sanitizeResult({ result: value })
    return safe ? [[key, safe]] : []
  }
  if (key === "errors") {
    const safe = sanitizeErrors({ errors: value })
    return safe?.length ? [[key, safe]] : []
  }
  if (key === "errorCodes") {
    const safe = sanitizeErrorCodes({ value })
    return safe ? [[key, safe]] : []
  }
  return []
}

function sanitizeMarketAndOrderEntry({ key, value, allowInvalidDecimal = false }) {
  if (key === "tradingRules") {
    const safe = sanitizeTradingRules({
      rules: value,
      allowInvalidDecimal,
    })
    return safe ? [[key, safe]] : []
  }
  if (key === "reconciliationBlockers" || key === "readinessBlockers") {
    const safe = sanitizeReadinessBlockerArray({
      value,
    })
    return safe ? [[key, safe]] : []
  }
  if (key === "supportedOrderTypes" || key === "failedGates" ||
      key === "sellEligibilityFailedGates") {
    const safe = sanitizeSafeTokenArray({
      value,
    })
    return safe ? [[key, safe]] : []
  }
  if (key === "activeOrders") {
    const safe = sanitizeActiveOrders({ orders: value })
    return safe ? Object.entries(safe) : []
  }
  return []
}

function sanitizeSpecialEntry({ key, value, allowInvalidDecimal = false }) {
  const failureOrResult = sanitizeFailureOrResultEntry({
    key,
    value,
  })
  if (failureOrResult.length > 0) {
    return failureOrResult
  }
  return sanitizeMarketAndOrderEntry({
    key,
    value,
    allowInvalidDecimal,
  })
}

function sanitizeEntry({ key, value, allowInvalidDecimal = false }) {
  if (key === "marketPrice") {
    return isRecord(value)
      ? sanitizeObjectEntry({
          key,
          value,
          fields: OBJECT_FIELDS.marketPrice,
          allowInvalidDecimal,
        })
      : sanitizeScalarEntry({
          key,
          value,
        })
  }
  if (SCALAR_FIELDS.has(key)) {
    return sanitizeScalarEntry({
      key,
      value,
    })
  }
  const fields = OBJECT_FIELDS[key]
  if (fields) {
    return sanitizeObjectEntry({
      key,
      value,
      fields,
      allowInvalidDecimal,
    })
  }
  return sanitizeSpecialEntry({
    key,
    value,
    allowInvalidDecimal,
  })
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
  const allowInvalidDecimal = isSafeTraceMessage(record.message)
  return Object.fromEntries(
    Object.entries(record).flatMap(([key, value]) => sanitizeEntry({
      key,
      value,
      allowInvalidDecimal,
    })),
  )
}
