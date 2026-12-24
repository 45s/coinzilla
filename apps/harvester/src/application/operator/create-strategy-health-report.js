const STRATEGY_HEALTH_STATUSES = new Set([
  "READY",
  "DEGRADED",
  "BLOCKED",
  "WAITING",
  "IDLE",
  "DISABLED",
  "FAILED",
  "SKIPPED",
  "WARNING",
])

const EVENT_DELIVERY_STATUSES = new Set([
  "RECEIVED",
  "WAITING",
  "BLOCKED",
  "FAILED",
  "SKIPPED",
])

const LIFECYCLE_STATUSES = new Set([
  "READY",
  "DEGRADED",
  "BLOCKED",
  "WAITING",
  "IDLE",
  "FAILED",
  "SKIPPED",
  "NOT_CREATED",
  "NOT_CHECKED",
  "NOT_ATTEMPTED",
  "NOT_REPORTED",
  "PENDING",
  "PERSISTED",
  "REJECTED",
  "SUBMITTED",
  "FILLED",
  "PARTIALLY_FILLED",
])

const SAFE_IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9:._-]{0,127}$/
const SAFE_REASON_CODE = /^[A-Z0-9_]{1,80}$/
const SAFE_REASON_TEXT = /^[A-Za-z0-9][A-Za-z0-9 _.,:;'()/%+=-]{0,511}$/

function safeIdentifier(value) {
  return typeof value === "string" && SAFE_IDENTIFIER.test(value) ? value : null
}

function safeReasonCode(value) {
  return typeof value === "string" && SAFE_REASON_CODE.test(value) ? value : null
}

function safeReasonText(value) {
  return typeof value === "string" &&
    SAFE_REASON_TEXT.test(value) &&
    /\s/.test(value) &&
    !/(api.?key|secret|access.?token|password|signature|authorization|cookie|credential|bearer)\s*[:=]\s*\S+|https?:\/\/|mongodb(?:\+srv)?:\/\//i.test(value)
    ? value
    : null
}

function safeCount(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : 0
}

function safeTimestamp(value) {
  return Number.isSafeInteger(value) && value > 0 ? value : null
}

function safeDuration(value) {
  return Number.isFinite(value) && value >= 0 ? Math.round(value) : null
}

function safeStatus({ value, allowed, fallback }) {
  return typeof value === "string" && allowed.has(value) ? value : fallback
}

function createAccountReadiness(accountReadiness) {
  if (!accountReadiness || typeof accountReadiness !== "object") {
    return null
  }
  return {
    scope: "ACCOUNT",
    status: safeStatus({ value: accountReadiness.status,
allowed: STRATEGY_HEALTH_STATUSES,
fallback: "WAITING" }),
    blocksTrading: accountReadiness.blocksTrading === true,
    reason: safeReasonText(accountReadiness.reason),
    blockers: Array.isArray(accountReadiness.blockers)
      ? accountReadiness.blockers.map(safeReasonCode).filter(Boolean)
      : [],
    warnings: Array.isArray(accountReadiness.warnings)
      ? accountReadiness.warnings.map(safeReasonCode).filter(Boolean)
      : [],
  }
}

function createEventDelivery(eventDelivery = {}) {
  const receivedCount = safeCount(eventDelivery.receivedCount)
  return {
    status: safeStatus({
      value: eventDelivery.status,
      allowed: EVENT_DELIVERY_STATUSES,
      fallback: receivedCount > 0 ? "RECEIVED" : "WAITING",
    }),
    receivedCount,
    lastReceivedAt: safeTimestamp(eventDelivery.lastReceivedAt),
    reasonCode: safeReasonCode(eventDelivery.reasonCode),
    reason: safeReasonText(eventDelivery.reason),
  }
}

function createEvaluation(evaluation = {}) {
  return {
    status: safeStatus({ value: evaluation.status,
allowed: STRATEGY_HEALTH_STATUSES,
fallback: "WAITING" }),
    count: safeCount(evaluation.count),
    lastEvaluatedAt: safeTimestamp(evaluation.lastEvaluatedAt),
    durationMs: safeDuration(evaluation.durationMs),
    reasonCode: safeReasonCode(evaluation.reasonCode),
    reason: safeReasonText(evaluation.reason),
    errorCode: safeReasonCode(evaluation.errorCode),
  }
}

function createDecision(decision = {}) {
  return {
    status: safeStatus({ value: decision.status,
allowed: STRATEGY_HEALTH_STATUSES,
fallback: "WAITING" }),
    action: safeIdentifier(decision.action),
    reasonCode: safeReasonCode(decision.reasonCode),
    reason: safeReasonText(decision.reason),
    evaluationId: safeIdentifier(decision.evaluationId),
    marketEventId: safeIdentifier(decision.marketEventId),
    decisionId: safeIdentifier(decision.decisionId),
  }
}

function createLifecycleStage({ stage = {}, fallbackStatus = "NOT_REPORTED" } = {}) {
  return {
    status: safeStatus({ value: stage.status,
allowed: LIFECYCLE_STATUSES,
fallback: fallbackStatus }),
    reasonCode: safeReasonCode(stage.reasonCode),
    reason: safeReasonText(stage.reason),
    id: safeIdentifier(stage.id),
    clientOrderId: safeIdentifier(stage.clientOrderId),
    brokerOrderId: safeIdentifier(stage.brokerOrderId),
    side: safeIdentifier(stage.side),
    quantity: safeIdentifier(stage.quantity),
    price: safeIdentifier(stage.price),
    scope: safeIdentifier(stage.scope),
    occurredAt: safeTimestamp(stage.occurredAt),
  }
}

function createOrders(orders = {}) {
  const states = Array.isArray(orders.states)
    ? orders.states
      .slice(0, 20)
      .map((state) => safeIdentifier(state))
      .filter(Boolean)
    : []
  return {
    status: safeStatus({ value: orders.status,
allowed: LIFECYCLE_STATUSES,
fallback: "NOT_REPORTED" }),
    count: safeCount(orders.count),
    openCount: safeCount(orders.openCount),
    submittedCount: safeCount(orders.submittedCount),
    filledCount: safeCount(orders.filledCount),
    rejectedCount: safeCount(orders.rejectedCount),
    pendingCount: safeCount(orders.pendingCount),
    states,
    lastClientOrderId: safeIdentifier(orders.lastClientOrderId),
    lastBrokerOrderId: safeIdentifier(orders.lastBrokerOrderId),
  }
}

function createAccounting(accounting = {}) {
  return {
    status: safeStatus({ value: accounting.status,
allowed: LIFECYCLE_STATUSES,
fallback: "NOT_REPORTED" }),
    persistedCount: safeCount(accounting.persistedCount),
    pendingCount: safeCount(accounting.pendingCount),
    failureCount: safeCount(accounting.failureCount),
    lastPersistedAt: safeTimestamp(accounting.lastPersistedAt),
    executionId: safeIdentifier(accounting.executionId),
    reasonCode: safeReasonCode(accounting.reasonCode),
    reason: safeReasonText(accounting.reason),
  }
}

function createInputSummary(inputSummary = {}) {
  const summary = {}
  for (const field of [
    "marketPrice",
    "availableQuote",
    "baseQuantity",
    "ownedOrderCount",
  ]) {
    const value = inputSummary[field]
    if (typeof value === "string" && /^[0-9]+(?:\.[0-9]+)?$/.test(value)) {
      summary[field] = value
    } else if (Number.isFinite(value) && value >= 0) {
      summary[field] = value
    }
  }
  for (const field of [
    "priceFresh",
    "bookFresh",
    "accountReady",
    "recoveryCycleActive",
    "reconciliationComplete",
    "marketMetadataReady",
  ]) {
    if (typeof inputSummary[field] === "boolean") {
      summary[field] = inputSummary[field]
    }
  }
  return summary
}

function isMarketFailed({ market, evaluation, decision } = {}) {
  return evaluation.status === "FAILED" ||
    decision.status === "FAILED" ||
    market.submission?.status === "FAILED" ||
    market.accounting?.status === "FAILED"
}

function isMarketBlocked({ decision, authorization } = {}) {
  return decision.status === "BLOCKED" ||
    authorization.status === "REJECTED" ||
    authorization.status === "BLOCKED"
}

function isMarketSkipped({ evaluation, decision } = {}) {
  return evaluation.status === "SKIPPED" || decision.status === "SKIPPED"
}

function isMarketWaiting({ eventDelivery, evaluation, decision } = {}) {
  return eventDelivery.status === "WAITING" ||
    evaluation.status === "WAITING" ||
    decision.status === "WAITING"
}

function isMarketIdle(decision) {
  return decision.status === "IDLE" || decision.action === "NO_ACTION"
}

function isMarketReady(decision) {
  return decision.status === "READY" || Boolean(decision.action)
}

function resolveMarketStatus({ market, eventDelivery, evaluation, decision, authorization }) {
  if (STRATEGY_HEALTH_STATUSES.has(market.status)) {
    return market.status
  }
  if (isMarketFailed({ market,
evaluation,
decision })) {
    return "FAILED"
  }
  if (isMarketBlocked({ decision,
authorization })) {
    return "BLOCKED"
  }
  if (isMarketSkipped({ evaluation,
decision })) {
    return "SKIPPED"
  }
  if (isMarketWaiting({ eventDelivery,
evaluation,
decision })) {
    return "WAITING"
  }
  if (isMarketIdle(decision)) {
    return "IDLE"
  }
  if (isMarketReady(decision)) {
    return "READY"
  }
  return "WAITING"
}

function resolveEffectiveStatus({ status, accountReadiness }) {
  if (status === "FAILED" || status === "BLOCKED") {
    return status
  }
  if (accountReadiness?.status === "BLOCKED" && accountReadiness.blocksTrading) {
    return "BLOCKED"
  }
  if (accountReadiness?.status === "WARNING" || status === "DEGRADED") {
    return "DEGRADED"
  }
  return status
}

function createStrategyMarketHealth({ market, accountReadiness, strategyId }) {
  const eventDelivery = createEventDelivery(market.eventDelivery)
  const evaluation = createEvaluation(market.evaluation)
  const decision = createDecision(market.decision)
  const noAction = decision.action === "NO_ACTION" || decision.status === "IDLE"
  const intent = createLifecycleStage({ stage: market.intent,
fallbackStatus: noAction ? "NOT_CREATED" : "NOT_REPORTED" })
  const authorization = createLifecycleStage({ stage: market.authorization,
fallbackStatus: noAction ? "NOT_CHECKED" : "NOT_REPORTED" })
  const submission = createLifecycleStage({ stage: market.submission,
fallbackStatus: noAction ? "NOT_ATTEMPTED" : "NOT_REPORTED" })
  const status = resolveMarketStatus({
    market,
    eventDelivery,
    evaluation,
    decision,
    authorization,
  })
  return {
    strategyId: safeIdentifier(strategyId),
    symbol: safeIdentifier(market.symbol),
    status,
    effectiveStatus: resolveEffectiveStatus({ status,
accountReadiness }),
    eventDelivery,
    evaluation,
    decision,
    intent,
    authorization,
    submission,
    orders: createOrders(market.orders),
    accounting: createAccounting(market.accounting),
    inputSummary: createInputSummary(market.inputSummary),
    accountReadiness,
    blockers: Array.isArray(market.blockers)
      ? market.blockers.map(safeReasonCode).filter(Boolean)
      : [],
    warnings: Array.isArray(market.warnings)
      ? market.warnings.map(safeReasonCode).filter(Boolean)
      : [],
  }
}

function resolveStrategyStatus({ strategy, markets }) {
  if (strategy.configured === "DISABLED" || strategy.configured === false) {
    return "DISABLED"
  }
  if (strategy.runtime === "FAILED") {
    return "FAILED"
  }
  if (markets.some(({ status }) => status === "FAILED")) {
    return "FAILED"
  }
  if (markets.some(({ status }) => status === "BLOCKED")) {
    return "BLOCKED"
  }
  if (markets.some(({ status }) => status === "WAITING")) {
    return "WAITING"
  }
  if (markets.length > 0 && markets.every(({ status }) => status === "IDLE")) {
    return "IDLE"
  }
  if (markets.some(({ status }) => status === "SKIPPED")) {
    return "SKIPPED"
  }
  return markets.length > 0 ? "READY" : "SKIPPED"
}

function createStrategyHealthReport({ strategy, accountReadiness }) {
  const markets = Array.isArray(strategy.markets)
    ? strategy.markets.map((market) => createStrategyMarketHealth({
      market,
      accountReadiness,
      strategyId: strategy.strategyId,
    }))
    : []
  const configured = strategy.configured === "DISABLED" || strategy.configured === false
    ? "DISABLED"
    : "ENABLED"
  const runtime = safeStatus({
    value: strategy.runtime,
    allowed: new Set(["INITIALIZED", "NOT_INITIALIZED", "FAILED"]),
    fallback: "NOT_INITIALIZED",
  })
  const status = resolveStrategyStatus({
    strategy: {
      ...strategy,
      configured,
      runtime,
    },
    markets,
  })
  return {
    strategyId: safeIdentifier(strategy.strategyId),
    configured,
    runtime,
    status,
    effectiveStatus: resolveEffectiveStatus({ status,
accountReadiness }),
    marketCount: markets.length,
    markets,
    blockers: markets.flatMap(({ blockers }) => blockers),
    warnings: markets.flatMap(({ warnings }) => warnings),
    accountReadiness,
  }
}

export function createStrategyHealthReports({ strategies = [], accountReadiness: accountInput } = {}) {
  if (!Array.isArray(strategies)) {
    return []
  }
  const accountReadiness = createAccountReadiness(accountInput)
  return strategies.map((strategy) => createStrategyHealthReport({
    strategy,
    accountReadiness,
  }))
}
