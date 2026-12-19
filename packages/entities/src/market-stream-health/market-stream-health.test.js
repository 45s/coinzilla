import assert from "node:assert/strict"
import test from "node:test"

import {
  MarketStreamHealth,
  MARKET_STREAM_HEALTH_STATUSES,
} from "./market-stream-health.js"

test("MarketStreamHealth normalizes and freezes an exchange-neutral health snapshot", () => {
  const health = new MarketStreamHealth({
    symbol: "btcusdt",
    status: "HEALTHY",
    observedAt: 1_700_000_000_000,
    recoveryAttempts: 0,
    connectionGeneration: 2,
  })

  assert.deepEqual(health.value, {
    symbol: "BTCUSDT",
    status: "HEALTHY",
    observedAt: 1_700_000_000_000,
    recoveryAttempts: 0,
    connectionGeneration: 2,
  })
  assert.equal(Object.isFrozen(health), true)
  assert.deepEqual(JSON.parse(JSON.stringify(health)), health.value)
})

test("MarketStreamHealth accepts only normalized status values and generic diagnostics", () => {
  assert.deepEqual(MARKET_STREAM_HEALTH_STATUSES, [
    "OBSERVING",
    "HEALTHY",
    "DEGRADED",
    "RECOVERING",
    "UNHEALTHY",
    "RECOVERED",
    "UNKNOWN",
  ])
  assert.throws(() => new MarketStreamHealth({
    symbol: "BTCUSDT",
    status: "AGGTRADE_GAP",
    observedAt: 1,
  }), /status/)
  assert.throws(() => new MarketStreamHealth({
    symbol: "BTCUSDT",
    status: "HEALTHY",
    observedAt: 1,
    lastAggTradeId: 10,
  }), /input/)
})

test("MarketStreamHealth supports UNKNOWN evidence without provider-specific fields", () => {
  const health = new MarketStreamHealth({
    symbol: "ethusdt",
    status: "UNKNOWN",
    observedAt: 2,
    reason: "INSUFFICIENT_PROVIDER_EVIDENCE",
  })
  assert.deepEqual(health.value, {
    symbol: "ETHUSDT",
    status: "UNKNOWN",
    observedAt: 2,
    reason: "INSUFFICIENT_PROVIDER_EVIDENCE",
  })
})

test("MarketStreamHealth rejects null, arrays and primitive inputs", () => {
  for (const input of [null, [], "BTCUSDT", 1]) {
    assert.throws(() => new MarketStreamHealth(input), /input/)
  }
})

test("MarketStreamHealth validates identity, timestamps, counters and reason", () => {
  const invalidInputs = [
    {
      symbol: "",
      status: "HEALTHY",
      observedAt: 1,
    },
    {
      symbol: "BTCUSDT",
      status: "HEALTHY",
      observedAt: -1,
    },
    {
      symbol: "BTCUSDT",
      status: "HEALTHY",
      observedAt: 1.5,
    },
    {
      symbol: "BTCUSDT",
      status: "RECOVERING",
      observedAt: 1,
      recoveryAttempts: -1,
    },
    {
      symbol: "BTCUSDT",
      status: "UNHEALTHY",
      observedAt: 1,
      reason: " ",
    },
  ]
  for (const input of invalidInputs) {
    assert.throws(() => new MarketStreamHealth(input))
  }
})
