import assert from "node:assert/strict"
import test from "node:test"
import { StrategyId } from "../domain/strategy-ids.js"
import { createOwnedBuyShutdownWorkflow } from "./create-owned-buy-shutdown-workflow.js"

function createOrder({
  clientOrderId,
  side = "BUY",
  status = "NEW",
  symbol = "ADAUSDT",
} = {}) {
  return {
    clientOrderId,
    brokerOrderId: `broker-${clientOrderId}`,
    side,
    status,
    market: { symbol },
  }
}

function createHarness({
  orders = [createOrder({ clientOrderId: "buy-1" })],
  owners = {},
  isStopping = () => true,
  cancelOwnedBuyOrdersForShutdown = async () => ({ ok: true }),
  reconcileOwnedOrders = async () => ({ ok: true }),
} = {}) {
  const ownership = new Map(Object.entries(owners))
  const state = {
    registry: {
      orders,
      getOwnership: ({ clientOrderId }) => ownership.get(clientOrderId),
    },
  }
  const workflow = createOwnedBuyShutdownWorkflow({
    state,
    isStopping,
    cancelOwnedBuyOrdersForShutdown,
    reconcileOwnedOrders,
  })
  return {
    state,
    workflow,
  }
}

const coinGrabberOwner = {
  strategyId: StrategyId.COIN_GRABBER,
}

test("reconciles only non-terminal owned BUYs for the requested market and strategy", async () => {
  const orders = [
    createOrder({ clientOrderId: "buy-target" }),
    createOrder({
      clientOrderId: "buy-other-market",
      symbol: "DOGEUSDT",
    }),
    createOrder({
      clientOrderId: "buy-terminal",
      status: "FILLED",
    }),
    createOrder({
      clientOrderId: "sell-active",
      side: "SELL",
    }),
    createOrder({ clientOrderId: "buy-unowned" }),
    createOrder({ clientOrderId: "buy-other-owner" }),
  ]
  const calls = []
  const harness = createHarness({
    orders,
    owners: {
      "buy-target": coinGrabberOwner,
      "buy-other-market": coinGrabberOwner,
      "buy-terminal": coinGrabberOwner,
      "sell-active": coinGrabberOwner,
      "buy-other-owner": { strategyId: StrategyId.LEGACY_POSITION_REDUCER },
    },
    reconcileOwnedOrders: async (input) => {
      calls.push(input)
      orders[0].status = "CANCELED"
      return { ok: true }
    },
  })

  const result = await harness.workflow.reconcileOwnedOrdersForShutdown({
    symbol: "ADAUSDT",
    strategyId: StrategyId.COIN_GRABBER,
  })

  assert.equal(result.ok, true)
  assert.deepEqual(calls, [{
    symbol: "ADAUSDT",
    strategyId: StrategyId.COIN_GRABBER,
    activeOnly: true,
    recoveryMode: true,
  }])
})

test("does not reconcile owned BUYs before the runtime enters stopping state", async () => {
  const harness = createHarness({
    isStopping: () => false,
  })

  const result = await harness.workflow.reconcileOwnedOrdersForShutdown()

  assert.equal(result.ok, false)
  assert.equal(result.errors[0].code, "SHUTDOWN_ORDER_RECONCILIATION_REQUIRES_STOPPING_STATE")
})

test("returns successfully when no active owned BUY remains to reconcile or cancel", async () => {
  const orders = [
    createOrder({
      clientOrderId: "terminal",
      status: "FILLED",
    }),
    createOrder({
      clientOrderId: "sell",
      side: "SELL",
    }),
    createOrder({ clientOrderId: "unowned" }),
  ]
  const harness = createHarness({
    orders,
    owners: {
      terminal: coinGrabberOwner,
      sell: coinGrabberOwner,
    },
  })

  const reconciled = await harness.workflow.reconcileOwnedOrdersForShutdown()
  const canceled = await harness.workflow.cancelOwnedBuysForShutdown()

  assert.equal(reconciled.ok, true)
  assert.deepEqual(reconciled.data.reconciledStrategyIds, [])
  assert.equal(canceled.ok, true)
  assert.deepEqual(canceled.data.canceledStrategyIds, [])
})

test("retries a failed BUY cancellation only after recovery-mode reconciliation", async () => {
  const order = createOrder({ clientOrderId: "buy-1" })
  const calls = []
  const harness = createHarness({
    orders: [order],
    owners: {
      "buy-1": coinGrabberOwner,
    },
    cancelOwnedBuyOrdersForShutdown: async (input) => {
      calls.push(["cancel", input])
      return {
        ok: false,
        errors: [new Error("cancel acknowledgement missing")],
      }
    },
    reconcileOwnedOrders: async (input) => {
      calls.push(["reconcile", input])
      order.status = "CANCELED"
      return { ok: true }
    },
  })

  const result = await harness.workflow.cancelOwnedBuysForShutdown({
    symbol: "ADAUSDT",
  })

  assert.equal(result.ok, true)
  assert.deepEqual(calls.map(([name]) => name), ["cancel", "reconcile"])
  assert.equal(calls[1][1].recoveryMode, true)
})

test("fails closed after bounded reconciliation cannot resolve an owned BUY", async () => {
  const harness = createHarness({
    owners: { "buy-1": coinGrabberOwner },
    reconcileOwnedOrders: async () => ({
      ok: false,
      errors: [new Error("authoritative reconciliation unavailable")],
    }),
  })

  const result = await harness.workflow.reconcileOwnedOrdersForShutdown()

  assert.equal(result.ok, false)
  assert.equal(result.errors[0].code, "SHUTDOWN_OWNED_ORDER_RECONCILIATION_UNRESOLVED")
  assert.equal(result.errors[0].reconciliationAttempts.length, 3)
})

test("catches thrown cancellation and reconciliation operations and preserves the unresolved BUY", async () => {
  const harness = createHarness({
    owners: { "buy-1": coinGrabberOwner },
    cancelOwnedBuyOrdersForShutdown: async () => {
      throw new Error("cancel transport failed")
    },
    reconcileOwnedOrders: async () => {
      throw new Error("reconciliation transport failed")
    },
  })

  const result = await harness.workflow.cancelOwnedBuysForShutdown()

  assert.equal(result.ok, false)
  assert.equal(result.errors[0].code, "SHUTDOWN_OWNED_BUY_CANCELLATION_UNRESOLVED")
  assert.equal(result.errors[0].cancellationAttempts.length, 3)
  assert.match(result.errors[0].cancellationAttempts[0].error, /cancel transport failed/)
  assert.match(result.errors[0].cancellationAttempts[0].reconciliationError, /reconciliation transport failed/)
})

test("does not cancel owned BUYs before the runtime enters stopping state", async () => {
  const harness = createHarness({
    isStopping: () => false,
  })

  const result = await harness.workflow.cancelOwnedBuysForShutdown()

  assert.equal(result.ok, false)
  assert.equal(result.errors[0].code, "SHUTDOWN_OWNED_BUY_CANCELLATION_REQUIRES_STOPPING_STATE")
})
