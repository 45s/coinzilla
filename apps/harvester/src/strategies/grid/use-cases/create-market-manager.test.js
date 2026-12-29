import test from "node:test"
import assert from "node:assert/strict"
import { createGridSettings } from "../domain/settings.js"
import { createGridRuntimeState } from "./runtime-state.js"

function createContext(overrides = {}) {
  const settings = createGridSettings({
    minRangePrice: 10,
    maxRangePrice: 14,
    levels: 4,
    amount: 80,
    symbol: "TESTUSDT",
    makerFee: 0,
    takerFee: 0.001,
    precision: 4,
    quantityPrecision: 2,
    settingsId: "grid-manager-test",
  })
  return createGridRuntimeState({
    settings,
    submitLimitOrder: async (order) => ({
      ...order,
      id: "order-1",
    }),
    cancelOwnedOrders: async () => ({
      ok: true,
      reconciled: true,
      remainingOrders: [],
      unresolvedOrders: [],
    }),
    isTradingReady: () => true,
    ...overrides,
  })
}

import { createGridMarketManager } from "./create-market-manager.js"

test("submits the previous empty BUY level on an exact price transition", async () => {
  const context = createContext()
  context.running = true
  context.currentPrice = 12
  const submitted = []
  const manager = createGridMarketManager({
    context,
    placeOrder: async (order) => {
      submitted.push(order)
    },
    processPendingFilledOrders: async () => {},
  })

  await manager.observePrice({
    currentPrice: 13,
  })

  assert.deepEqual(submitted, [
    {
      side: "BUY",
      price: 11,
    },
  ])
})

function createRateLimitWait() {
  let release
  let signalStarted
  const started = new Promise((resolve) => {
    signalStarted = resolve
  })
  return {
    started,
    wait: async (milliseconds) => {
      assert.equal(milliseconds, 10_000,
        "Farmzilla's initial placement pacing must wait ten seconds.")
      signalStarted()
      await new Promise((resolve) => {
        release = resolve
      })
    },
    release: () => release(),
  }
}

function createSequentialInitialOrderFixture() {
  const settings = createGridSettings({
    minRangePrice: 10,
    maxRangePrice: 111,
    levels: 101,
    amount: 101,
    symbol: "TESTUSDT",
    makerFee: 0,
    takerFee: 0.001,
    precision: 5,
    quantityPrecision: 2,
    settingsId: "grid-sequential-initial-orders",
  })
  const rateLimitWait = createRateLimitWait()
  const context = createGridRuntimeState({
    settings,
    submitLimitOrder: async () => undefined,
    cancelOwnedOrders: async () => ({
      ok: true,
      reconciled: true,
      remainingOrders: [],
      unresolvedOrders: [],
    }),
    isTradingReady: () => true,
    wait: rateLimitWait.wait,
  })
  context.currentPrice = 112
  const metrics = {
    submittedPrices: [],
    activeSubmissions: 0,
    maximumConcurrentSubmissions: 0,
  }
  const manager = createGridMarketManager({
    context,
    placeOrder: async ({ price }) => {
      metrics.activeSubmissions += 1
      metrics.maximumConcurrentSubmissions = Math.max(
        metrics.maximumConcurrentSubmissions,
        metrics.activeSubmissions,
      )
      metrics.submittedPrices.push(price)
      await Promise.resolve()
      metrics.activeSubmissions -= 1
      return { id: "grid-order" }
    },
    processPendingFilledOrders: async () => {},
  })
  return {
    manager,
    metrics,
    rateLimitWait,
  }
}

test("submits initial BUY orders sequentially and waits before the 100th order", async () => {
  const fixture = createSequentialInitialOrderFixture()
  const startPromise = fixture.manager.start()
  await fixture.rateLimitWait.started

  assert.equal(fixture.metrics.submittedPrices.length, 99,
    "Exactly 99 initial BUYs must be submitted before the 100th-order delay.")
  assert.equal(fixture.metrics.maximumConcurrentSubmissions, 1,
    "Initial BUY submissions must be awaited sequentially, not launched concurrently.")

  fixture.rateLimitWait.release()
  await startPromise

  assert.equal(fixture.metrics.submittedPrices.length, 101,
    "Every eligible initial BUY level must be submitted after the rate-limit wait.")
  assert.equal(fixture.metrics.maximumConcurrentSubmissions, 1,
    "The initial order sequence must remain strictly sequential after the wait.")
})
