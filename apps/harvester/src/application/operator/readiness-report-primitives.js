
export const CHECK_SOURCES = Object.freeze({
  "runtime.lifecycle": "Harvester runtime lifecycle snapshot",
  "configuration.validation": "Resolved effective Harvester configuration",
  "broker.connection": "Existing connected BrokerPort composition result",
  "broker.capabilities": "Application-owned BROKER_PORT_METHODS contract",
  "process.restoration": "Verified durable operational-state process ledger",
  "account.preflight": "Account snapshot manager durable PREFLIGHT audit",
  "account.open-orders": "Account snapshot manager durable open-order audit",
  "account.safety-blocker": "Existing account-scoped safety-blocker projection",
  "user-data.reconciliation": "User-data subscription and authoritative reconciliation state",
  "engine.market-snapshots": "Existing trading-engine operator market snapshot query",
  "startup.failure": "Original Harvester startup stage error code",
  "market.route": "Per-symbol market-data provider identity and subscription state",
  "market.price": "Accepted market-price event and existing engine freshness snapshot",
  "market.data-health": "Harvester-owned aggregation of existing market route, price, book and volatility readiness evidence",
  "market.book": "Accepted order-book event and existing engine freshness snapshot",
  "market.metadata": "Existing exchange market metadata validation snapshot",
  "market.volatility": "Candle-history service snapshot and engine protection state",
  "market.engine-safety": "Existing per-market engine submission blockers",
})


export function isTimestamp(value) {
  return Number.isSafeInteger(value) && value >= 0
}


export function ageMs({ observedAt, timestamp } = {}) {
  if (!isTimestamp(observedAt) || !isTimestamp(timestamp)) {
    return null
  }
  return Math.max(0, observedAt - timestamp)
}


export function safeIdentity(identity) {
  if (!identity || typeof identity !== "object") {
    return null
  }
  return {
    providerInstanceId: identity.providerInstanceId ?? null,
    providerType: identity.providerType ?? null,
    environment: identity.environment ?? null,
  }
}


export function getCheckSeverity({ status, blocksTrading } = {}) {
  if (status === "BLOCKED" && blocksTrading) {
    return "CRITICAL"
  }
  if (status === "WARNING") {
    return "WARNING"
  }
  return "INFO"
}


export function getEvidenceState(status) {
  if (status === "PASS") {
    return "CURRENT"
  }
  if (status === "WARNING") {
    return "DEGRADED"
  }
  if (status === "BLOCKED") {
    return "MISSING_OR_UNSAFE"
  }
  return "NOT_APPLICABLE"
}


/**
 * Create a structured, source-labelled diagnostic without performing operational work.
 *
 * @param {object} options
 * @returns {object} One immutable-ready diagnostic record.
 */
export function createCheck({
  id,
  scope,
  status,
  code,
  message,
  expected,
  remediation,
  details = {},
  observedAt,
  blocksTrading,
  possibleCauses = [],
  recovery = null,
} = {}) {
  const blocks = blocksTrading ?? status === "BLOCKED"
  const sourceOfTruth = CHECK_SOURCES[id] ?? "Harvester startup readiness projection"
  return {
    id,
    scope,
    status,
    severity: getCheckSeverity({ status,
blocksTrading: blocks }),
    evidenceState: getEvidenceState(status),
    code,
    sourceOfTruth,
    observedAt,
    expected,
    observed: details,
    diagnosis: message,
    message,
    possibleCauses,
    recovery,
    impact: blocks ? "TRADING_BLOCKED" : "NO_GLOBAL_TRADING_IMPACT",
    remediation,
    operatorAction: remediation,
    blocksTrading: blocks,
    details,
  }
}


export function freezeValue(value) {
  if (Array.isArray(value)) {
    return Object.freeze(value.map(freezeValue))
  }
  if (value && typeof value === "object") {
    const entries = Object.entries(value).map(([key, entry]) => [key, freezeValue(entry)])
    return Object.freeze(Object.fromEntries(entries))
  }
  return value
}
