import { validateMarketStreamHealthInput } from "./validate-market-stream-health-input.js"

export const MARKET_STREAM_HEALTH_STATUSES = Object.freeze([
  "OBSERVING", "HEALTHY", "DEGRADED", "RECOVERING", "UNHEALTHY", "RECOVERED", "UNKNOWN",
])

/** Immutable exchange-neutral health observation; provider protocol data stays in adapters. */
export class MarketStreamHealth {
  constructor(input = {}) {
    validateMarketStreamHealthInput({
      input,
      supportedStatuses: MARKET_STREAM_HEALTH_STATUSES,
    })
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
