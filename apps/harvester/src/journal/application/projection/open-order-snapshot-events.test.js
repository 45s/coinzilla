import assert from "node:assert/strict"
import test from "node:test"
import { handleOpenOrderSnapshotEvent } from "./open-order-snapshot-events.js"

function createInput() {
  return {
    data: { phase: "OPENING",
      observedAt: 100,
      readiness: "READY",
      orderCount: 0,
      orders: [],
      blockReasons: [] },
    fileName: "session.jsonl",
    session: { started: false,
      stoppedOutcome: undefined,
      hasTradingActivity: false },
    state: { openOrderSnapshots: [],
      ordersByClientId: new Map() },
  }
}

function createOrder(overrides = {}) {
  return {
    clientOrderId: "client-1",
    brokerOrderId: "broker-1",
    symbol: "BTCUSDT",
    side: "BUY",
    type: "LIMIT",
    quantity: "1",
    executedQuantity: "0",
    status: "NEW",
    ...overrides,
  }
}

test("projects READY and BLOCKED account-wide open-order snapshots", () => {
  const ready = createInput()
  handleOpenOrderSnapshotEvent(ready)
  assert.equal(ready.state.openOrderSnapshots[0].readiness, "READY")
  const blocked = createInput()
  blocked.data.readiness = "BLOCKED"
  blocked.data.blockReasons = ["UNOWNED_OPEN_ORDERS:1"]
  handleOpenOrderSnapshotEvent(blocked)
  assert.deepEqual(blocked.state.openOrderSnapshots[0].blockReasons, ["UNOWNED_OPEN_ORDERS:1"])
})

test("projects RECONCILED orders only when every immutable ownership field matches", () => {
  const input = createInput()
  const order = createOrder({ price: "10" })
  input.data.readiness = "RECONCILED"
  input.data.orders = [order]
  input.data.orderCount = 1
  input.state.ordersByClientId.set(order.clientOrderId, {
    ...order,
    cumulativeFillQuantity: "0",
  })
  handleOpenOrderSnapshotEvent(input)
  assert.equal(input.state.openOrderSnapshots[0].orders[0].brokerOrderId, "broker-1")
})

test("rejects invalid open-order metadata, ownership and readiness invariants", () => {
  const cases = [
    ["invalid phase", (x) => { x.data.phase = "UNKNOWN" }, /phase is invalid/],
    ["closing before start", (x) => { x.data.phase = "CLOSING" }, /requires a started Journal session/],
    ["closing after stop", (x) => { x.data.phase = "CLOSING"; x.session.started = true; x.session.stoppedOutcome = "STOPPED" }, /has not stopped/],
    ["recovery before start", (x) => { x.data.phase = "RECOVERY" }, /requires a started/],
    ["preflight after activity", (x) => { x.data.phase = "PREFLIGHT"; x.session.started = true }, /must precede trading activity/],
    ["invalid observed time", (x) => { x.data.observedAt = -1 }, /non-negative safe integer/],
    ["backwards observed time", (x) => { x.session.lastOpenOrdersObservedAt = 101 }, /moved backwards/],
    ["invalid readiness", (x) => { x.data.readiness = "UNKNOWN" }, /readiness is invalid/],
    ["invalid orders", (x) => { x.data.orders = null }, /must be arrays/],
    ["invalid block reasons", (x) => { x.data.blockReasons = null }, /must be arrays/],
    ["incorrect order count", (x) => { x.data.orderCount = 1 }, /does not match orders/],
    ["READY with blockers", (x) => { x.data.blockReasons = ["BLOCKED"] }, /READY open-order snapshot/],
    ["RECONCILED without orders", (x) => { x.data.readiness = "RECONCILED" }, /requires owned orders/],
    ["BLOCKED without reasons", (x) => { x.data.readiness = "BLOCKED" }, /must contain block reasons/],
    ["invalid order side", (x) => { x.data.orders = [createOrder({ side: "HOLD" })]; x.data.orderCount = 1 }, /side must be BUY or SELL/],
    ["executed quantity exceeds quantity", (x) => { x.data.orders = [createOrder({ executedQuantity: "2" })]; x.data.orderCount = 1 }, /exceeds original quantity/],
    ["duplicate order identity", (x) => { x.data.orders = [createOrder(), createOrder()]; x.data.orderCount = 2 }, /duplicate order identities/],
    ["non-active reconciled order", (x) => { x.data.readiness = "RECONCILED"; x.data.orders = [createOrder({ status: "FILLED" })]; x.data.orderCount = 1 }, /non-active order/],
    ["missing reconciled client ID", (x) => { x.data.readiness = "RECONCILED"; x.data.orders = [createOrder({ clientOrderId: undefined })]; x.data.orderCount = 1 }, /missing clientOrderId/],
    ["unowned reconciled order", (x) => { x.data.readiness = "RECONCILED"; x.data.orders = [createOrder()]; x.data.orderCount = 1 }, /contradicts durable Harvester ownership/],
  ]
  for (const [label, mutate, expected] of cases) {
    const input = createInput()
    mutate(input)
    assert.throws(() => handleOpenOrderSnapshotEvent(input), expected, label)
  }
})
