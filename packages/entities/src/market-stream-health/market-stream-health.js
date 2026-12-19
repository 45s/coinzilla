const INPUT_KEYS = new Set([
  "symbol", "status", "observedAt", "recoveryAttempts", "connectionGeneration", "reason",
])

export const MARKET_STREAM_HEALTH_STATUSES = Object.freeze([
  "OBSERVING", "HEALTHY", "DEGRADED", "RECOVERING", "UNHEALTHY", "RECOVERED", "UNKNOWN",
])

function validateInput(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new TypeError("MarketStreamHealth input should be an object")
  }
  if (Object.keys(input).some((key) => !INPUT_KEYS.has(key))) {
    throw new TypeError("MarketStreamHealth input contains an unsupported field")
  }
  if (typeof input.symbol !== "string" || !input.symbol.trim()) {
    throw new TypeError("MarketStreamHealth.symbol should be a non-empty string")
  }
  if (!MARKET_STREAM_HEALTH_STATUSES.includes(input.status)) {
    throw new TypeError("MarketStreamHealth.status is unsupported")
  }
  if (!Number.isSafeInteger(input.observedAt) || input.observedAt < 0) {
    throw new TypeError("MarketStreamHealth.observedAt should be a non-negative safe integer")
  }
  for (const field of ["recoveryAttempts", "connectionGeneration"]) {
    if (input[field] !== undefined && (!Number.isSafeInteger(input[field]) || input[field] < 0)) {
      throw new TypeError(`MarketStreamHealth.${field} should be a non-negative safe integer`)
    }
  }
  if (input.reason !== undefined &&
      (typeof input.reason !== "string" || !input.reason.trim() || input.reason !== input.reason.trim())) {
    throw new TypeError("MarketStreamHealth.reason should be a non-empty trimmed string")
  }
}

/** Immutable exchange-neutral health observation; provider protocol data stays in adapters. */
export class MarketStreamHealth {
  constructor(input = {}) {
    validateInput(input)
    this.symbol = input.symbol.trim().toUpperCase()
    for (const field of ["status", "observedAt", "recoveryAttempts", "connectionGeneration", "reason"]) {
      if (input[field] !== undefined) {
        this[field] = input[field]
      }
    }
    Object.freeze(this)
  }

  get value() {
    return { ...this }
  }

  toJSON() {
    return this.value
  }
}
