import assert from "node:assert/strict"
import nodeTest from "node:test"

import { proveStrategySafety } from "./prove-strategy-safety.js"

const test = (...args) => {
  const [name, ...testArgs] = args
  return nodeTest(`[prove-strategy-safety.test.js] ${name}`, ...testArgs)
}

function createContext({ orders = [], ownershipByClientId = new Map() } = {}) {
  return {
    tradingEnabled: true,
    tradingEngine: {
      getOrders: () => orders,
      getOrderOwnership: ({ clientOrderId }) => ownershipByClientId.get(clientOrderId),
    },
    strategyShutdownCoordinator: {
      getSafetySnapshot: () => [{ strategyId: "CONSERVATIVE", status: "SAFE_TO_SHUTDOWN" }],
      waitUntilSafe: async () => ({ ok: true }),
      isSafeToShutdown: () => true,
    },
    failureRecorder: {
      runPhaseSafely: async ({ operation }) => {
        try {
          await operation()
          return { ok: true }
        } catch (error) {
          return { ok: false, errors: [error] }
        }
      },
    },
  }
}

test("rejects shutdown when any strategy-owned SELL remains OPEN after participant proof", async () => {
  const order = {
    clientOrderId: "owned-sell-client",
    brokerOrderId: "exchange-sell-1",
    side: "SELL",
    status: "OPEN",
    market: { symbol: "DOGEUSDT" },
  }
  const context = createContext({
    orders: [order],
    ownershipByClientId: new Map([[
      order.clientOrderId,
      { strategyId: "LEGACY_POSITION_REDUCER", purpose: "RECOVERY_SELL" },
    ]]),
  })

  await assert.rejects(
    proveStrategySafety(context),
    (error) => {
      assert.equal(error.code, "UNRESOLVED_OWNED_ORDERS_REMAIN")
      assert.deepEqual(error.unresolvedOrders, [{
        strategyId: "LEGACY_POSITION_REDUCER",
        market: "DOGEUSDT",
        side: "SELL",
        clientOrderId: "owned-sell-client",
        brokerOrderId: "exchange-sell-1",
        status: "OPEN",
        reason: "OWNED_ORDER_NOT_TERMINAL",
      }])
      return true
    },
  )
})

test("rejects shutdown when an order is present in the owned registry but its owner cannot be proven", async () => {
  const context = createContext({
    orders: [{
      clientOrderId: "unknown-owner-client",
      side: "BUY",
      status: "UNKNOWN",
      market: { symbol: "LINKUSDT" },
    }],
  })

  await assert.rejects(
    proveStrategySafety(context),
    (error) => {
      assert.equal(error.code, "UNRESOLVED_OWNED_ORDERS_REMAIN")
      assert.equal(error.unresolvedOrders[0].reason, "ORDER_OWNERSHIP_UNPROVEN")
      return true
    },
  )
})

test("allows shutdown when every registered order is authoritatively terminal", async () => {
  const context = createContext({
    orders: [{
      clientOrderId: "terminal-client",
      side: "BUY",
      status: "CANCELED",
      market: { symbol: "ADAUSDT" },
    }],
    ownershipByClientId: new Map([[
      "terminal-client",
      { strategyId: "CONSERVATIVE" },
    ]]),
  })

  await assert.doesNotReject(proveStrategySafety(context))
})


test("LINK-like and ADA-like open BUYs remain in the final report without cancellation acknowledgements", async () => {
  const orders = [
    {
      clientOrderId: "f28f7d8534d34810bc8e2738e0a4dabe",
      brokerOrderId: "631080",
      side: "BUY",
      status: "OPEN",
      market: { symbol: "LINKUSDT" },
    },
    {
      clientOrderId: "b9e02b49f8fe4272b5e7fcb482e22703",
      brokerOrderId: "202333",
      side: "BUY",
      status: "OPEN",
      market: { symbol: "ADAUSDT" },
    },
    {
      clientOrderId: "gc-aggressive-sell-client",
      brokerOrderId: "gc-aggressive-sell-777",
      side: "SELL",
      status: "PARTIALLY_FILLED",
      market: { symbol: "ZROUSDT" },
    },
  ]
  const context = createContext({
    orders,
    ownershipByClientId: new Map([
      [orders[0].clientOrderId, { strategyId: "CG_coinGrabber" }],
      [orders[1].clientOrderId, { strategyId: "legacy-position-reducer" }],
      [orders[2].clientOrderId, { strategyId: "GC-aggressive" }],
    ]),
  })

  await assert.rejects(
    proveStrategySafety(context),
    (error) => {
      assert.equal(error.code, "UNRESOLVED_OWNED_ORDERS_REMAIN")
      assert.deepEqual(
        error.unresolvedOrders.map((order) => ({
          clientOrderId: order.clientOrderId,
          brokerOrderId: order.brokerOrderId,
          market: order.market,
          status: order.status,
        })),
        [
          {
            clientOrderId: "f28f7d8534d34810bc8e2738e0a4dabe",
            brokerOrderId: "631080",
            market: "LINKUSDT",
            status: "OPEN",
          },
          {
            clientOrderId: "b9e02b49f8fe4272b5e7fcb482e22703",
            brokerOrderId: "202333",
            market: "ADAUSDT",
            status: "OPEN",
          },
          {
            clientOrderId: "gc-aggressive-sell-client",
            brokerOrderId: "gc-aggressive-sell-777",
            market: "ZROUSDT",
            status: "PARTIALLY_FILLED",
          },
        ],
      )
      return true
    },
  )
})
