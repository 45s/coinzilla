import assert from "node:assert/strict"
import test from "node:test"

import { isMarketStreamHealthBlocking } from "./is-market-stream-health-blocking.js"

test("requires a supported broker capability before market health can pass", () => {
  for (const capabilityStatus of ["UNSUPPORTED", "UNKNOWN", "INVALID", null, undefined]) {
    assert.equal(isMarketStreamHealthBlocking({
      capabilityStatus,
      healthStatus: "HEALTHY",
    }), true)
  }
})

test("fails closed when a supported broker has not supplied an initial health snapshot", () => {
  assert.equal(isMarketStreamHealthBlocking({
    capabilityStatus: "SUPPORTED",
    healthStatus: null,
  }), true)
  assert.equal(isMarketStreamHealthBlocking({
    capabilityStatus: "SUPPORTED",
  }), true)
})

test("allows only neutral observing, degraded-grace, healthy and recovered states", () => {
  for (const healthStatus of ["OBSERVING", "DEGRADED", "HEALTHY", "RECOVERED"]) {
    assert.equal(isMarketStreamHealthBlocking({
      capabilityStatus: "SUPPORTED",
      healthStatus,
    }), false)
  }
})

test("blocks recovering, unhealthy, unknown and unrecognized states", () => {
  for (const healthStatus of ["RECOVERING", "UNHEALTHY", "UNKNOWN", "BINANCE_GAP"]) {
    assert.equal(isMarketStreamHealthBlocking({
      capabilityStatus: "SUPPORTED",
      healthStatus,
    }), true)
  }
})

test("fails closed when the provider capability declaration is missing", () => {
  assert.equal(isMarketStreamHealthBlocking({ healthStatus: "HEALTHY" }), true)
  assert.equal(isMarketStreamHealthBlocking({ capabilityStatus: null }), true)
})
