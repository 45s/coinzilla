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

test("submits initial BUY orders sequentially and waits before the 100th order", async () => {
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
  let releaseRateLimitWait
  let signalRateLimitWait
  const rateLimitWaitStarted = new Promise((resolve) => {
    signalRateLimitWait = resolve
  })
  const submittedPrices = []
  let activeSubmissions = 0
  let maximumConcurrentSubmissions = 0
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
    wait: async (milliseconds) => {
      assert.equal(milliseconds, 10_000,
        "Farmzilla's initial placement pacing must wait ten seconds.")
      signalRateLimitWait()
      await new Promise((resolve) => {
        releaseRateLimitWait = resolve
      })
    },
  })
  context.currentPrice = 112
  const manager = createGridMarketManager({
    context,
    placeOrder: async ({ price }) => {
      activeSubmissions += 1
      maximumConcurrentSubmissions = Math.max(
        maximumConcurrentSubmissions,
        activeSubmissions,
      )
      submittedPrices.push(price)
      await Promise.resolve()
      activeSubmissions -= 1
      return { id: "grid-order" }
    },
    processPendingFilledOrders: async () => {},
  })

  const startPromise = manager.start()
  await rateLimitWaitStarted

  assert.equal(submittedPrices.length, 99,
    "Exactly 99 initial BUYs must be submitted before the 100th-order delay.")
  assert.equal(maximumConcurrentSubmissions, 1,
    "Initial BUY submissions must be awaited sequentially, not launched concurrently.")

  releaseRateLimitWait()
  await startPromise

  assert.equal(submittedPrices.length, 101,
    "Every eligible initial BUY level must be submitted after the rate-limit wait.")
  assert.equal(maximumConcurrentSubmissions, 1,
    "The initial order sequence must remain strictly sequential after the wait.")
})
