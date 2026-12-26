import assert from "node:assert/strict"
import test from "node:test"
import { applyRecoverySellCancellation } from "./recovery-sell-cancellation-application.js"
import { fixture } from "../../../test/fixtures/recovery-sell-test-fixtures.js"

function cancelFixture({ status = "CANCELED",
  executedQuantity = "0" } = {}) {
  const f = fixture(status)
  const order = { ...f.order,
    executedQuantity: { amount: executedQuantity },
    originalQuantity: { amount: "10" } }
  f.registry.applyUpdate = () => ({ registry: f.registry,
    unknown: false,
    stale: false })
  f.context.reconcileTerminalOrderFills = async () => ({ ok: true })
  return { ...f,
    order }
}

test("completes a partial non-FILLED terminal cancellation", async () => {
  const f = cancelFixture({ status: "CANCELED",
    executedQuantity: "2" })
  const result = await applyRecoverySellCancellation({ context: f.context,
    order: f.ownedOrder,
    canceledOrder: f.order,
    symbol: "ADAUSDT",
    strategyId: "RS_recoverySeller" })
  assert.equal(result.ok, true, JSON.stringify(result))
  assert.deepEqual(result.data, { canceled: true })
  assert.equal(f.calls.some(([kind]) => kind === "cancelled"), true)
})

test("rejects non-FILLED terminal orders that report the full original quantity", async () => {
  const f = cancelFixture({ status: "CANCELED",
    executedQuantity: "10" })
  const result = await applyRecoverySellCancellation({ context: f.context,
    order: f.ownedOrder,
    canceledOrder: f.order,
    symbol: "ADAUSDT",
    strategyId: "RS_recoverySeller" })
  assert.equal(result.ok, false)
  assert.equal(f.calls.some(([kind]) => kind === "pause"), true)
})

test("completes FILLED cancellation races with or without an injected completion use case", async () => {
  const f = cancelFixture({ status: "FILLED",
    executedQuantity: "10" })
  const result = await applyRecoverySellCancellation({ context: f.context,
    order: f.ownedOrder,
    canceledOrder: f.order,
    symbol: "ADAUSDT",
    strategyId: "RS_recoverySeller" })
  assert.equal(result.data.filled, true)
  assert.equal(f.context.state.completedOrderTransitions.has("client-1"), true)
  const custom = cancelFixture({ status: "FILLED",
    executedQuantity: "10" })
  const completed = await applyRecoverySellCancellation({ context: custom.context,
    order: custom.ownedOrder,
    canceledOrder: custom.order,
    symbol: "ADAUSDT",
    completeFilledRecoverySell: async () => ({ ok: true,
    data: { completed: true } }) })
  assert.deepEqual(completed.data, { completed: true })
})

test("fails closed for non-terminal and unreconciled cancellation outcomes", async () => {
  const open = cancelFixture({ status: "OPEN",
    executedQuantity: "0" })
  assert.equal((await applyRecoverySellCancellation({ context: open.context,
    order: open.ownedOrder,
    canceledOrder: open.order,
    symbol: "ADAUSDT" })).ok, false)
  const failed = cancelFixture({ status: "CANCELED",
    executedQuantity: "2" })
  failed.context.reconcileTerminalOrderFills = async () => ({ ok: false,
    errors: [new Error("fills unavailable")] })
  assert.equal((await applyRecoverySellCancellation({ context: failed.context,
    order: failed.ownedOrder,
    canceledOrder: failed.order,
    symbol: "ADAUSDT" })).ok, false)
})
