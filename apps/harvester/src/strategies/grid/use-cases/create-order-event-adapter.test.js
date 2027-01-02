import assert from "node:assert/strict"
import test from "node:test"
import { createGridOrderEventAdapter } from "./create-order-event-adapter.js"

function createOwnedOrder(overrides = {}) {
  return {
    market: { symbol: "GRIDUSDT" },
    brokerOrderId: "broker-order-1",
    clientOrderId: "client-order-1",
    side: "BUY",
    status: "PARTIALLY_FILLED",
    executedQuantity: { amount: "1" },
    ...overrides,
  }
}

test("applies canonical execution fills to the matching Grid runtime", async () => {
  const events = []
  const runtime = {
    observeOrder: async (event) => events.push(event),
  }
  const adapter = createGridOrderEventAdapter({
    runtimes: new Map([["GRIDUSDT", runtime]]),
  })
  const order = createOwnedOrder()
  const fill = { id: "fill-1" }

  const result = await adapter.applyExecutionFill({
    order,
    fill,
  })

  assert.equal(adapter.requiresProviderProvenance, true)
  assert.equal(result.ok, true)
  assert.equal(events.length, 1)
  assert.deepEqual(events[0].executedOrder, {
    ...order,
    symbol: "GRIDUSDT",
    orderId: "broker-order-1",
    clientOrderId: "client-order-1",
  })
  assert.equal(events[0].fill, fill)
})

test("reconciles every canonical terminal fill before the terminal order snapshot", async () => {
  const events = []
  const runtime = {
    observeOrder: async (event) => events.push(event),
  }
  const adapter = createGridOrderEventAdapter({
    runtimes: new Map([["GRIDUSDT", runtime]]),
  })
  const order = createOwnedOrder({ status: "FILLED" })
  const canonicalFills = [{ id: "fill-1" }, { id: "fill-2" }]

  const result = await adapter.reconcileTerminalOrder({
    order,
    canonicalFills,
  })

  assert.equal(result.ok, true)
  assert.equal(events.length, 3)
  assert.equal(events[0].fill, canonicalFills[0])
  assert.equal(events[1].fill, canonicalFills[1])
  assert.equal(events[2].fill, undefined)
  assert.equal(events[2].executedOrder.status, "FILLED")
})

test("fails closed when a Grid execution event has no runtime for its market", async () => {
  const adapter = createGridOrderEventAdapter({ runtimes: new Map() })
  const result = await adapter.applyExecutionFill({
    order: createOwnedOrder(),
    fill: { id: "fill-1" },
  })
  assert.equal(result.ok, false)
})

test("reconciles terminal orders with default empty fills and fallback broker identity", async () => {
  const events = []
  const runtime = {
    observeOrder: async (event) => events.push(event),
  }
  const adapter = createGridOrderEventAdapter({
    runtimes: new Map([["GRIDUSDT", runtime]]),
  })
  const result = await adapter.reconcileTerminalOrder({
    order: {
      market: { symbol: "GRIDUSDT" },
      orderId: "fallback-order-id",
      side: "SELL",
      status: "CANCELED",
    },
  })
  assert.equal(result.ok, true)
  assert.equal(events.length, 1)
  assert.equal(events[0].executedOrder.orderId, "fallback-order-id")
  assert.equal(events[0].fill, undefined)
})

test("fails closed when a terminal Grid order has no active market runtime", async () => {
  const adapter = createGridOrderEventAdapter({ runtimes: new Map() })
  const result = await adapter.reconcileTerminalOrder({
    order: {
      market: { symbol: "GRIDUSDT" },
      orderId: "terminal-order",
      side: "SELL",
      status: "CANCELED",
    },
  })
  assert.equal(result.ok, false)
})

test("uses the remaining canonical broker identity fallbacks", async () => {
  for (const [order, expectedOrderId] of [
    [{ id: "id-fallback" }, "id-fallback"],
    [{ clientOrderId: "client-fallback" }, "client-fallback"],
  ]) {
    const events = []
    const runtime = {
      observeOrder: async (event) => events.push(event),
    }
    const adapter = createGridOrderEventAdapter({
      runtimes: new Map([["GRIDUSDT", runtime]]),
    })

    const result = await adapter.reconcileTerminalOrder({
      order: {
        market: { symbol: "GRIDUSDT" },
        side: "SELL",
        status: "CANCELED",
        ...order,
      },
    })

    assert.equal(result.ok, true)
    assert.equal(events[0].executedOrder.orderId, expectedOrderId)
  }
})

test("fails closed when the execution event does not contain a market identity", async () => {
  const adapter = createGridOrderEventAdapter({ runtimes: new Map() })
  const result = await adapter.applyExecutionFill({
    order: {},
    fill: { id: "fill-without-market" },
  })

  assert.equal(result.ok, false)
})
