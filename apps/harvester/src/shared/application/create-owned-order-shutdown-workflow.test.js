import assert from "node:assert/strict"
import { test as nodeTest } from "node:test"

import { createOwnedOrderShutdownWorkflow } from "./create-owned-order-shutdown-workflow.js"

function createOwnedSellReconciler({ reconcile, calls, order } = {}) {
  return async () => {
    calls.reconcile += 1
    return reconcile
      ? reconcile({
        order,
        calls,
      })
      : { ok: true }
  }
}

function createOwnedSellCanceller({ cancel, reconcileUnknown, calls, order } = {}) {
  return async (options = {}) => {
    if (options.reconcileOnly === true) {
      calls.unknownReconcile += 1
      return reconcileUnknown
        ? reconcileUnknown({
          order,
          calls,
        })
        : {
          ok: false,
          errors: [new Error("UNKNOWN order reconciliation unavailable")],
        }
    }
    calls.cancel += 1
    return cancel
      ? cancel({
        order,
        calls,
      })
      : {
        ok: true,
        data: { canceled: 1 },
      }
  }
}

function createOwnedSellShutdownHarness({ cancel,
  reconcile,
  reconcileUnknown,
} = {}) {
  const order = {
    clientOrderId: "shutdown-sell-client",
    brokerOrderId: "shutdown-sell-broker",
    side: "SELL",
    status: "OPEN",
    market: { id: "market-ada",
      symbol: "ADAUSDT" },
  }
  const state = {
    registry: {
      orders: [order],
      getOwnership: () => ({ strategyId: "CG_coinGrabber" }),
    },
  }
  const calls = {
    cancel: 0,
    reconcile: 0,
    unknownReconcile: 0,
  }
  const workflow = createOwnedOrderShutdownWorkflow({
    state,
    pairs: { ADAUSDT: { enabled: true } },
    isStopping: () => true,
    getCurrentMarketMetadata: () => ({ market: { id: "market-ada" } }),
    runTransition: ({ task }) => task(),
    cancelAndReconcileRecoverySells: createOwnedSellCanceller({
      cancel,
      reconcileUnknown,
      calls,
      order,
    }),
    reconcileOwnedOrders: createOwnedSellReconciler({
      reconcile,
      calls,
      order,
    }),
  })
  return { workflow,
    order,
    calls }
}

nodeTest("cancels an owned open SELL and verifies terminality before shutdown can pass", async () => {
  const harness = createOwnedSellShutdownHarness({
    cancel: async ({ order }) => {
      order.status = "CANCELED"
      return { ok: true,
        data: { canceled: 1 } }
    },
  })

  const result = await harness.workflow.cancelOwnedSellsForShutdown({
    symbols: ["ADAUSDT"],
  })
  const audit = await harness.workflow.auditOwnedSellTerminality({
    symbols: ["ADAUSDT"],
  })

  assert.equal(result.ok, true)
  assert.equal(harness.calls.cancel, 1)
  assert.equal(harness.order.status, "CANCELED")
  assert.equal(audit.ok, true)
  assert.equal(audit.data.terminal, true)
  assert.deepEqual(audit.data.findings, [])
})

nodeTest("retries a transient owned SELL cancellation failure and succeeds after terminal reconciliation", async () => {
  const harness = createOwnedSellShutdownHarness({
    cancel: async ({ order,
      calls }) => {
      if (calls.cancel === 1) {
        return { ok: false,
          errors: [new Error("temporary exchange failure")] }
      }
      order.status = "CANCELED"
      return { ok: true,
        data: { canceled: 1 } }
    },
  })

  const result = await harness.workflow.cancelOwnedSellsForShutdown({
    symbols: ["ADAUSDT"],
  })

  assert.equal(result.ok, true)
  assert.equal(harness.calls.cancel, 2)
  assert.equal(harness.calls.reconcile, 1)
  assert.equal(harness.order.status, "CANCELED")
})

nodeTest("keeps shutdown incomplete after bounded persistent cancellation failures", async () => {
  const harness = createOwnedSellShutdownHarness({
    cancel: async () => ({
      ok: false,
      errors: [new Error("exchange unavailable")],
    }),
  })

  const result = await harness.workflow.cancelOwnedSellsForShutdown({
    symbols: ["ADAUSDT"],
  })

  assert.equal(result.ok, false)
  assert.equal(harness.calls.cancel, 3)
  assert.equal(harness.calls.reconcile, 3)
  assert.equal(result.errors[0].code, "SHUTDOWN_OWNED_SELL_CANCELLATION_UNRESOLVED")
  assert.equal(result.errors[0].unresolvedOrders[0].clientOrderId, "shutdown-sell-client")
  assert.equal(harness.order.status, "OPEN")
})

nodeTest("reconciles a fill racing SELL cancellation as terminal rather than treating the cancel response as proof", async () => {
  const harness = createOwnedSellShutdownHarness({
    cancel: async ({ order }) => {
      order.status = "FILLED"
      return { ok: false,
        cancellationOutcome: "OUTCOME_UNKNOWN" }
    },
  })

  const result = await harness.workflow.cancelOwnedSellsForShutdown({
    symbols: ["ADAUSDT"],
  })

  assert.equal(result.ok, true)
  assert.equal(harness.calls.cancel, 1)
  assert.equal(harness.calls.reconcile, 1)
  assert.equal(harness.order.status, "FILLED")
})


nodeTest("does not treat a successful cancellation API response as terminal while the order remains OPEN", async () => {
  const harness = createOwnedSellShutdownHarness({
    cancel: async () => ({ ok: true,
      data: { canceled: 1 } }),
  })

  const result = await harness.workflow.cancelOwnedSellsForShutdown({
    symbols: ["ADAUSDT"],
  })

  assert.equal(result.ok, false)
  assert.equal(harness.calls.cancel, 3)
  assert.equal(harness.calls.reconcile, 3)
  assert.equal(result.errors[0].code, "SHUTDOWN_OWNED_SELL_CANCELLATION_UNRESOLVED")
  assert.equal(harness.order.status, "OPEN")
})

nodeTest("keeps an UNKNOWN owned SELL unresolved and does not issue a blind cancellation", async () => {
  const harness = createOwnedSellShutdownHarness({
    cancel: async () => {
      throw new Error("An UNKNOWN order must not be canceled without authoritative reconciliation")
    },
  })
  harness.order.status = "UNKNOWN"

  const result = await harness.workflow.cancelOwnedSellsForShutdown({
    symbols: ["ADAUSDT"],
  })

  assert.equal(result.ok, false)
  assert.equal(harness.calls.cancel, 0)
  assert.equal(harness.calls.unknownReconcile, 3)
  assert.equal(harness.calls.reconcile, 3)
  assert.equal(result.errors[0].code, "SHUTDOWN_OWNED_SELL_CANCELLATION_UNRESOLVED")
  assert.equal(result.errors[0].unresolvedOrders[0].status, "UNKNOWN")
})



function cancelMultiMarketOwnedSells({ orders, owners, calls } = {}) {
  return async ({ symbol }) => {
    calls.push(symbol)
    for (const order of orders) {
      if (order.market.symbol === symbol &&
          owners.get(order.clientOrderId)?.strategyId === "CG_coinGrabber") {
        order.status = "CANCELED"
      }
    }
    return {
      ok: true,
      data: { canceled: true },
    }
  }
}

function cancelMultiStrategyOwnedSells({ orders, owners, calls } = {}) {
  return async ({ strategyId, positionId, cycleId }) => {
    calls.push({
      strategyId,
      positionId,
      cycleId,
    })
    for (const order of orders) {
      const owner = owners.get(order.clientOrderId)
      if (owner.strategyId === strategyId &&
          owner.positionId === positionId &&
          owner.cycleId === cycleId) {
        order.status = "CANCELED"
      }
    }
    return {
      ok: true,
      data: { canceled: 1 },
    }
  }
}

function createMultiMarketOwnedSellFixture() {
  const orders = [
    { clientOrderId: "ada-sell-1",
      side: "SELL",
      status: "OPEN",
      market: { id: "ada",
      symbol: "ADAUSDT" } },
    { clientOrderId: "ada-sell-2",
      side: "SELL",
      status: "PARTIALLY_FILLED",
      market: { id: "ada",
      symbol: "ADAUSDT" } },
    { clientOrderId: "doge-sell-1",
      side: "SELL",
      status: "OPEN",
      market: { id: "doge",
      symbol: "DOGEUSDT" } },
    { clientOrderId: "manual-or-unknown",
      side: "SELL",
      status: "OPEN",
      market: { id: "doge",
      symbol: "DOGEUSDT" } },
  ]
  const owners = new Map([
    ["ada-sell-1", { strategyId: "CG_coinGrabber" }],
    ["ada-sell-2", { strategyId: "CG_coinGrabber" }],
    ["doge-sell-1", { strategyId: "CG_coinGrabber" }],
  ])
  const calls = []
  const workflow = createOwnedOrderShutdownWorkflow({
    state: {
      registry: {
        orders,
        getOwnership: ({ clientOrderId }) => owners.get(clientOrderId),
      },
    },
    pairs: {
      ADAUSDT: { enabled: true },
      DOGEUSDT: { enabled: true },
    },
    isStopping: () => true,
    getCurrentMarketMetadata: ({ symbol }) => ({
      market: { id: symbol === "ADAUSDT" ? "ada" : "doge" },
    }),
    runTransition: ({ task }) => task(),
    cancelAndReconcileRecoverySells: cancelMultiMarketOwnedSells({
      orders,
      owners,
      calls,
    }),
    reconcileOwnedOrders: async () => ({ ok: true }),
  })
  return { orders,
    calls,
    workflow }
}

function createMultiStrategyOwnedSellFixture() {
  const orders = [
    { clientOrderId: "cg-sell",
      side: "SELL",
      status: "OPEN",
      market: { id: "ada",
      symbol: "ADAUSDT" } },
    { clientOrderId: "lpr-sell",
      side: "SELL",
      status: "PARTIALLY_FILLED",
      market: { id: "ada",
      symbol: "ADAUSDT" } },
    { clientOrderId: "aggressive-sell",
      side: "SELL",
      status: "OPEN",
      market: { id: "ada",
      symbol: "ADAUSDT" } },
  ]
  const owners = new Map([
    ["cg-sell", { strategyId: "CG_coinGrabber" }],
    ["lpr-sell", { strategyId: "legacy-position-reducer",
      positionId: "lpr-position",
      cycleId: "lpr-cycle" }],
    ["aggressive-sell", { strategyId: "GC-aggressive",
      positionId: "grid-lot",
      cycleId: "grid-cycle" }],
  ])
  const calls = []
  const workflow = createOwnedOrderShutdownWorkflow({
    state: {
      registry: {
        orders,
        getOwnership: ({ clientOrderId }) => owners.get(clientOrderId),
      },
    },
    pairs: { ADAUSDT: { enabled: true } },
    isStopping: () => true,
    getCurrentMarketMetadata: () => ({ market: { id: "ada" } }),
    runTransition: ({ task }) => task(),
    cancelAndReconcileRecoverySells: cancelMultiStrategyOwnedSells({
      orders,
      owners,
      calls,
    }),
    reconcileOwnedOrders: async () => ({ ok: true }),
  })
  return { orders,
    calls,
    workflow }
}


nodeTest("resolves an UNKNOWN owned SELL before requesting cancellation", async () => {
  const harness = createOwnedSellShutdownHarness({
    reconcileUnknown: async ({ order }) => {
      order.status = "OPEN"
      return {
        ok: true,
        data: { reconciled: true },
      }
    },
    cancel: async ({ order }) => {
      order.status = "CANCELED"
      return {
        ok: true,
        data: { canceled: 1 },
      }
    },
  })
  harness.order.status = "UNKNOWN"

  const result = await harness.workflow.cancelOwnedSellsForShutdown({
    symbols: ["ADAUSDT"],
  })

  assert.equal(result.ok, true)
  assert.equal(harness.calls.unknownReconcile, 1)
  assert.equal(harness.calls.cancel, 1)
  assert.equal(harness.order.status, "CANCELED")
})


nodeTest("processes proven-owned SELLs across markets without cancelling unknown-owner orders", async () => {
  const { orders,
    calls,
    workflow } = createMultiMarketOwnedSellFixture()
  const result = await workflow.cancelOwnedSellsForShutdown({
    symbols: ["ADAUSDT", "DOGEUSDT"],
  })

  assert.equal(result.ok, false)
  assert.deepEqual(calls, ["ADAUSDT", "DOGEUSDT"])
  assert.equal(orders[0].status, "CANCELED")
  assert.equal(orders[1].status, "CANCELED")
  assert.equal(orders[2].status, "CANCELED")
  assert.equal(orders[3].status, "OPEN")
  assert.equal(result.errors[0].unresolvedOrders[0].reason, "ORDER_OWNERSHIP_UNPROVEN")
  const audit = await workflow.auditOwnedSellTerminality({
    symbols: ["ADAUSDT", "DOGEUSDT"],
  })
  assert.equal(audit.data.terminal, false)
})

nodeTest("cancels owned SELLs through each strategy's owner-scoped cancellation path", async () => {
  const { orders,
    calls,
    workflow } = createMultiStrategyOwnedSellFixture()
  const result = await workflow.cancelOwnedSellsForShutdown({
    symbols: ["ADAUSDT"],
  })
  const audit = await workflow.auditOwnedSellTerminality({
    symbols: ["ADAUSDT"],
  })

  assert.equal(result.ok, true)
  assert.deepEqual(calls.map(({ strategyId }) => strategyId).sort(), [
    "CG_coinGrabber",
    "GC-aggressive",
    "legacy-position-reducer",
  ])
  assert.equal(orders.every((order) => order.status === "CANCELED"), true)
  assert.equal(audit.data.terminal, true)
})



function createDefaultOwnedBuyOrders() {
  return [
    { clientOrderId: "cg-buy",
      brokerOrderId: "cg-broker",
      side: "BUY",
      status: "OPEN",
      market: { symbol: "ADAUSDT" } },
    { clientOrderId: "lpr-buy",
      brokerOrderId: "lpr-broker",
      side: "BUY",
      status: "PARTIALLY_FILLED",
      market: { symbol: "ADAUSDT" } },
    { clientOrderId: "aggressive-buy",
      brokerOrderId: "aggressive-broker",
      side: "BUY",
      status: "OPEN",
      market: { symbol: "ADAUSDT" } },
  ]
}

function createOwnedBuyShutdownDependencies({ orders,
  owners,
  calls,
  cancel,
  reconcile } = {}) {
  return {
    state: {
      registry: {
        orders,
        getOwnership: ({ clientOrderId }) => owners.get(clientOrderId),
      },
    },
    isStopping: () => true,
    cancelOwnedBuyOrdersForShutdown: async ({ strategyId,
      symbol } = {}) => {
      calls.cancel.push(strategyId)
      if (cancel) {
        return cancel({ strategyId,
          symbol,
          orders,
          owners,
          calls })
      }
      for (const order of orders) {
        if (owners.get(order.clientOrderId)?.strategyId === strategyId &&
            (symbol === undefined || order.market.symbol === symbol)) {
          order.status = "CANCELED"
        }
      }
      return { ok: true }
    },
    reconcileOwnedOrders: async ({ strategyId,
      symbol } = {}) => {
      calls.reconcile.push(strategyId)
      return reconcile
        ? reconcile({ strategyId,
          symbol,
          orders,
          owners,
          calls })
        : { ok: true }
    },
    cancelAndReconcileRecoverySells: async () => ({ ok: true }),
    getCurrentMarketMetadata: () => ({ market: { id: "ADAUSDT" } }),
    runTransition: ({ task }) => task(),
  }
}

function createOwnedBuyShutdownHarness({ cancel,
  reconcile,
  orders: suppliedOrders } = {}) {
  const orders = suppliedOrders ?? createDefaultOwnedBuyOrders()
  const owners = new Map([
    ["cg-buy", { strategyId: "CG_coinGrabber" }],
    ["lpr-buy", { strategyId: "legacy-position-reducer" }],
    ["aggressive-buy", { strategyId: "GC-aggressive" }],
  ])
  const calls = {
    cancel: [],
    reconcile: [],
  }
  const workflow = createOwnedOrderShutdownWorkflow(
    createOwnedBuyShutdownDependencies({
      orders,
      owners,
      calls,
      cancel,
      reconcile,
    }),
  )
  return {
    workflow,
    orders,
    owners,
    calls,
  }
}

nodeTest("cancels BUYs for every registered strategy owner through owner-scoped workflows", async () => {
  const harness = createOwnedBuyShutdownHarness()

  const result = await harness.workflow.cancelOwnedBuysForShutdown({
    symbol: "ADAUSDT",
  })

  assert.equal(result.ok, true)
  assert.deepEqual(harness.calls.cancel.sort(), [
    "CG_coinGrabber",
    "GC-aggressive",
    "legacy-position-reducer",
  ])
  assert.equal(harness.orders.every((order) => order.status === "CANCELED"), true)
})

nodeTest("honors a requested canonical strategy scope without cancelling sibling BUY owners", async () => {
  const harness = createOwnedBuyShutdownHarness()

  const result = await harness.workflow.cancelOwnedBuysForShutdown({
    symbol: "ADAUSDT",
    strategyId: "legacy-position-reducer",
  })

  assert.equal(result.ok, true)
  assert.deepEqual(harness.calls.cancel, ["legacy-position-reducer"])
  assert.equal(harness.orders.find((order) => order.clientOrderId === "lpr-buy").status, "CANCELED")
  assert.equal(harness.orders.find((order) => order.clientOrderId === "cg-buy").status, "OPEN")
  assert.equal(harness.orders.find((order) => order.clientOrderId === "aggressive-buy").status, "OPEN")
})

nodeTest("does not accept a successful BUY cancellation response while an owned order remains OPEN", async () => {
  const harness = createOwnedBuyShutdownHarness({
    cancel: async () => ({ ok: true }),
  })

  const result = await harness.workflow.cancelOwnedBuysForShutdown({
    symbol: "ADAUSDT",
  })

  assert.equal(result.ok, false)
  assert.equal(harness.calls.cancel.length, 9)
  assert.equal(result.errors[0].code, "SHUTDOWN_OWNED_BUY_CANCELLATION_UNRESOLVED")
  assert.ok(result.errors[0].unresolvedOrders.length > 0)
})

nodeTest("does not replay historical terminal BUY orders during the final shutdown reconciliation sweep", async () => {
  const orders = [{
    clientOrderId: "lpr-filled-buy",
    brokerOrderId: "lpr-filled-broker",
    side: "BUY",
    status: "FILLED",
    market: { symbol: "ADAUSDT" },
  }]
  const harness = createOwnedBuyShutdownHarness({ orders })

  const result = await harness.workflow.reconcileOwnedOrdersForShutdown({
    symbol: "ADAUSDT",
  })

  assert.equal(result.ok, true)
  assert.deepEqual(harness.calls.reconcile, [],
    "The owning cancellation/fill workflow already reconciles terminal transitions; shutdown must not replay every historical terminal order.")
})


nodeTest("retries active owner reconciliation after a concurrent registry change", async () => {
  const orders = [{
    clientOrderId: "cg-buy",
    brokerOrderId: "cg-broker",
    side: "BUY",
    status: "OPEN",
    market: { symbol: "ADAUSDT" },
  }]
  let attempts = 0
  const harness = createOwnedBuyShutdownHarness({
    orders,
    reconcile: async () => {
      attempts += 1
      if (attempts === 1) {
        return {
          ok: false,
          errors: [new Error("Order registry changed while REST reconciliation was in progress")],
        }
      }
      orders[0].status = "CANCELED"
      return { ok: true }
    },
  })

  const result = await harness.workflow.reconcileOwnedOrdersForShutdown()

  assert.equal(result.ok, true)
  assert.equal(attempts, 2)
  assert.equal(orders[0].status, "CANCELED")
})
