import assert from "node:assert/strict"
import test from "node:test"
import { logRequestFailure,
  logRequestRecovery } from "./trading-history-api-failure-logging.js"

test("rate limits repeated request failures and reports route recovery with suppression counts", () => {
  const originalNow = Date.now
  const now = 1_000
  Date.now = () => now
  try {
    const errors = []
    const infos = []
    const logger = { error: (entry) => errors.push(entry),
      info: (entry) => infos.push(entry) }
    const error = Object.assign(new Error("database unavailable"), { code: "DB_DOWN" })
    const request = { logger,
      error,
      method: "GET",
      route: "/api/v1/trading/orders",
      operation: "listOrders" }
    logRequestFailure(request)
    logRequestFailure(request)
    assert.equal(errors.length, 1)
    logRequestRecovery({ logger,
      method: "GET",
      route: "/api/v1/trading/orders" })
    assert.equal(infos[0].previousErrorCode, "DB_DOWN")
    assert.equal(infos[0].suppressedCount, 1)
    logRequestRecovery({ logger,
      method: "GET",
      route: "/api/v1/trading/orders" })
    assert.equal(infos.length, 1)
  } finally {
    Date.now = originalNow
  }
})

test("logs a new failure after the interval and contains diagnostic logger failures", () => {
  const originalNow = Date.now
  let now = 1_000
  Date.now = () => now
  try {
    const entries = []
    const logger = { error: (entry) => entries.push(entry),
      info() {} }
    const request = { logger,
      error: new Error("timeout"),
      method: "POST",
      route: "/api/v1/trading/fills" }
    logRequestFailure(request)
    logRequestFailure(request)
    now += 60_001
    logRequestFailure(request)
    assert.equal(entries.length, 2)
    assert.equal(entries[1].suppressedCount, 1)
    logRequestRecovery({ logger,
      method: "POST",
      route: "/api/v1/trading/fills" })
    logRequestFailure({ logger: { error() { throw new Error("logger failed") } },
      error: new Error("failure"),
      method: "GET",
      route: "/failure" })
    logRequestRecovery({ logger: { info() { throw new Error("logger failed") } },
      method: "GET",
      route: "/failure" })
  } finally {
    Date.now = originalNow
  }
})

test("does not require a logger and safely ignores recovery without an info method", () => {
  logRequestFailure({ error: new Error("failure"),
    method: "GET",
    route: "/no-logger" })
  logRequestRecovery({ logger: {},
    method: "GET",
    route: "/no-logger" })
})
