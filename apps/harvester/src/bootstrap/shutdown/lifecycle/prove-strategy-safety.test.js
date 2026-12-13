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
