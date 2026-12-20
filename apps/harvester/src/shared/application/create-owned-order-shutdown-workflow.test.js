import assert from "node:assert/strict"
import { test as nodeTest } from "node:test"

import { createOwnedOrderShutdownWorkflow } from "./create-owned-order-shutdown-workflow.js"

const STRATEGY_ID = "CG_coinGrabber"

function createOrder({ clientOrderId, side, status = "OPEN" } = {}) {
  return {
    clientOrderId,
    brokerOrderId: `exchange-${clientOrderId}`,
    side,
    status,
    market: {
      id: "market-ada",
      symbol: "ADAUSDT",
    },
  }
}

function createShutdownActions({
  orders,
  calls,
  cancelOwnedBuyOrdersForShutdown,
  reconcileOwnedOrders,
} = {}) {
  return {
    cancelOwnedBuyOrdersForShutdown: async (options = {}) => {
      calls.cancelBuys.push(options)
      if (cancelOwnedBuyOrdersForShutdown) {
        return cancelOwnedBuyOrdersForShutdown({
          options,
          orders,
          calls,
        })
      }
      for (const order of orders) {
        if (order.side === "BUY" && order.status === "OPEN") {
          order.status = "CANCELED"
        }
      }
      return { ok: true }
    },
    reconcileOwnedOrders: async (options = {}) => {
      calls.reconcile.push(options)
      return reconcileOwnedOrders
        ? reconcileOwnedOrders({
          options,
          orders,
          calls,
        })
        : { ok: true }
    },
    cancelAndReconcileRecoverySells: async (options = {}) => {
      calls.cancelSells.push(options)
      return { ok: true }
    },
  }
}

function createShutdownHarness({
  orders = [],
  cancelOwnedBuyOrdersForShutdown,
  reconcileOwnedOrders,
  isStopping = () => true,
} = {}) {
  const calls = {
    cancelBuys: [],
    reconcile: [],
    cancelSells: [],
  }
  const state = {
    registry: {
      orders,
      getOwnership: ({ clientOrderId }) => ({
        strategyId: STRATEGY_ID,
        positionId: clientOrderId?.startsWith("sell") ? "sell-position" : "buy-position",
      }),
    },
  }
  const workflow = createOwnedOrderShutdownWorkflow({
    state,
    pairs: { ADAUSDT: { enabled: true } },
    isStopping,
    runTransition: ({ task }) => task(),
    ...createShutdownActions({
      orders,
      calls,
      cancelOwnedBuyOrdersForShutdown,
      reconcileOwnedOrders,
    }),
  })
  return {
    calls,
    orders,
    workflow,
  }
}

nodeTest("cancels owned BUYs while preserving a canonical active Recovery SELL", async () => {
  const buy = createOrder({
    clientOrderId: "buy-ada",
    side: "BUY",
  })
  const sell = createOrder({
    clientOrderId: "sell-ada",
    side: "SELL",
  })
  const harness = createShutdownHarness({
    orders: [buy, sell],
  })

  const result = await harness.workflow.cancelOwnedBuysForShutdown({
    symbols: ["ADAUSDT"],
  })

  assert.equal(result.ok, true, "Owned BUY cancellation should complete.")
  assert.equal(buy.status, "CANCELED", "The owned BUY must reach a terminal state.")
  assert.equal(sell.status, "OPEN", "A canonical Recovery SELL must remain resting.")
  assert.equal(harness.calls.cancelBuys.length, 1, "The shutdown workflow must issue the owned-BUY cancellation.")
  assert.deepEqual(harness.calls.cancelSells, [], "The shared shutdown workflow must never cancel a SELL.")
})

nodeTest("reconciles all owned orders without requiring a valid active SELL to become terminal", async () => {
  const sell = createOrder({
    clientOrderId: "sell-ada",
    side: "SELL",
  })
  const harness = createShutdownHarness({
    orders: [sell],
  })

  const result = await harness.workflow.reconcileOwnedOrdersForShutdown({
    symbols: ["ADAUSDT"],
  })

  assert.equal(result.ok, true, "Canonical reconciliation may succeed while a valid SELL remains OPEN.")
  assert.equal(sell.status, "OPEN", "Reconciliation must not cancel or terminalize the active SELL.")
  assert.equal(harness.calls.reconcile.length, 1, "The active SELL must still receive canonical state reconciliation.")
  assert.equal(harness.calls.reconcile[0].recoveryMode, true, "Shutdown reconciliation must not run ordinary strategy transitions.")
  assert.equal(harness.calls.reconcile[0].activeOnly, true, "Shutdown reconciliation must remain scoped to active owned orders.")
  assert.deepEqual(harness.calls.cancelSells, [], "Order reconciliation must not invoke SELL cancellation.")
})

nodeTest("keeps shutdown incomplete when canonical order reconciliation fails", async () => {
  const sell = createOrder({
    clientOrderId: "sell-ada",
    side: "SELL",
  })
  const harness = createShutdownHarness({
    orders: [sell],
    reconcileOwnedOrders: async () => ({
      ok: false,
      errors: [Object.assign(new Error("canonical order lookup unavailable"), {
        code: "CANONICAL_ORDER_LOOKUP_UNAVAILABLE",
      })],
    }),
  })

  const result = await harness.workflow.reconcileOwnedOrdersForShutdown({
    symbols: ["ADAUSDT"],
  })

  assert.equal(result.ok, false, "A SELL with unverified canonical state must remain a shutdown blocker.")
  assert.equal(sell.status, "OPEN", "A failed lookup must not trigger an unsafe SELL cancellation.")
  assert.equal(harness.calls.reconcile.every((options) => options.recoveryMode === true), true, "Every bounded shutdown reconciliation attempt must use recovery mode.")
  assert.equal(result.stage, "SHUTDOWN_OWNED_ORDER_RECONCILIATION", "The failure must identify the reconciliation barrier.")
})

nodeTest("keeps shutdown incomplete while an owned BUY remains non-terminal", async () => {
  const buy = createOrder({
    clientOrderId: "buy-ada",
    side: "BUY",
  })
  const sell = createOrder({
    clientOrderId: "sell-ada",
    side: "SELL",
  })
  const harness = createShutdownHarness({
    orders: [buy, sell],
    cancelOwnedBuyOrdersForShutdown: async () => ({ ok: true }),
  })

  const result = await harness.workflow.cancelOwnedBuysForShutdown({
    symbols: ["ADAUSDT"],
  })

  assert.equal(result.ok, false, "An unresolved owned BUY must still block shutdown.")
  assert.equal(buy.status, "OPEN", "The unresolved BUY must remain visible as a blocker.")
  assert.equal(sell.status, "OPEN", "The independent covered SELL must remain untouched.")
  assert.equal(result.errors[0].code, "SHUTDOWN_OWNED_BUY_CANCELLATION_UNRESOLVED", "The blocker must identify BUY cancellation.")
  assert.equal(harness.calls.reconcile.every((options) => options.recoveryMode === true), true, "BUY cancellation follow-up reconciliation must use recovery mode.")
})

nodeTest("does not expose generic owned-SELL cancellation or SELL-terminality operations", () => {
  const harness = createShutdownHarness({
    orders: [createOrder({
      clientOrderId: "sell-ada",
      side: "SELL",
    })],
  })

  assert.equal(harness.workflow.cancelOwnedSellsForShutdown, undefined, "The shared shutdown API must not expose generic SELL cancellation.")
  assert.equal(harness.workflow.auditOwnedSellTerminality, undefined, "The shared shutdown API must not expose generic SELL terminality.")
})
