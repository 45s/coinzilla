import assert from "node:assert/strict"
import test from "node:test"
import { applyRecoverySellCancellation } from "./recovery-sell-cancellation-application.js"
import {
  createCanonicalOrder,
  fixture,
} from "../../../test/fixtures/recovery-sell-test-fixtures.js"

test("publishes confirmed partial cancellations after terminal fill reconciliation", async () => {
  const f = fixture("CANCELED")
  const result = await applyRecoverySellCancellation({
    context: f.context,
    order: f.ownedOrder,
    canceledOrder: f.order,
    symbol: "ADAUSDT",
    strategyId: "RS_recoverySeller",
  })
  assert.deepEqual(result.data, { canceled: true })
  assert.equal(f.calls.some(([kind]) => kind === "cancelled"), true)
  assert.equal(f.context.state.reconciledTerminalOrderClientIds.has("client-1"), true)
})

test("fails closed when cancellation is unconfirmed or terminal fills are not reconciled", async () => {
  const unconfirmed = fixture("OPEN")
  assert.equal((await applyRecoverySellCancellation({
    context: unconfirmed.context,
    order: unconfirmed.ownedOrder,
    canceledOrder: unconfirmed.order,
    symbol: "ADAUSDT",
  })).ok, false)
  assert.equal(unconfirmed.calls.some(([kind]) => kind === "pause"), true)

  const unreconciled = fixture("CANCELED")
  unreconciled.context.reconcileTerminalOrderFills = async () => ({
    ok: false,
    errors: [new Error("fills unavailable")],
  })
  assert.equal((await applyRecoverySellCancellation({
    context: unreconciled.context,
    order: unreconciled.ownedOrder,
    canceledOrder: unreconciled.order,
    symbol: "ADAUSDT",
  })).ok, false)
})

test("rejects non-FILLED terminal orders reporting full original execution", async () => {
  const f = fixture("CANCELED")
  const fullyExecuted = createCanonicalOrder({
    status: "CANCELED",
    executedQuantity: "10",
    market: f.market,
  })
  const result = await applyRecoverySellCancellation({
    context: f.context,
    order: f.ownedOrder,
    canceledOrder: fullyExecuted,
    symbol: "ADAUSDT",
  })
  assert.equal(result.ok, false)
  assert.equal(f.calls.some(([kind]) => kind === "pause"), true)
})

test("completes FILLED cancellation races with and without an injected completion use case", async () => {
  const f = fixture("FILLED")
  const result = await applyRecoverySellCancellation({
    context: f.context,
    order: f.ownedOrder,
    canceledOrder: f.order,
    symbol: "ADAUSDT",
    strategyId: "RS_recoverySeller",
  })
  assert.deepEqual(result.data, {
    filled: true,
    canceled: false,
    terminalReconciled: true,
  })
  assert.equal(f.context.state.completedOrderTransitions.has("client-1"), true)

  const injected = fixture("FILLED")
  const completed = await applyRecoverySellCancellation({
    context: injected.context,
    order: injected.ownedOrder,
    canceledOrder: injected.order,
    symbol: "ADAUSDT",
    completeFilledRecoverySell: async () => ({ ok: true,
      data: { completed: true } }),
  })
  assert.deepEqual(completed.data, { completed: true })
})
