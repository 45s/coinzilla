import assert from "node:assert/strict"
import test from "node:test"
import { resolveRecoverySellCancellationOrder } from "./recovery-sell-stale-order-reconciliation.js"
import { fixture } from "../../../test/fixtures/recovery-sell-test-fixtures.js"

test("applies a current cancellation update without canonical lookup", async () => {
  const f = fixture("CANCELED")
  const result = await resolveRecoverySellCancellationOrder({ context: f.context,
    order: f.ownedOrder,
    canceledOrder: f.order,
    symbol: "ADAUSDT" })
  assert.equal(result.ok, false)
  assert.equal(f.calls.some(([kind]) => kind === "pause"), true)
})

test("uses the latest registered terminal state when the cancellation response is stale", async () => {
  const f = fixture("CANCELED")
  const latest = { ...f.order,
    status: "FILLED" }
  f.registry.applyUpdate = () => ({ registry: f.registry,
    stale: true,
    unknown: false })
  f.registry.getOrder = () => latest
  const result = await resolveRecoverySellCancellationOrder({ context: f.context,
    order: f.ownedOrder,
    canceledOrder: f.order,
    symbol: "ADAUSDT" })
  assert.equal(result.data.canceledOrder, latest)
})

test("reconciles stale non-terminal state against canonical broker evidence", async () => {
  const f = fixture("OPEN")
  f.registry.applyUpdate = () => ({ registry: f.registry,
    stale: true,
    unknown: false })
  f.registry.getOrder = () => f.ownedOrder
  const result = await resolveRecoverySellCancellationOrder({ context: f.context,
    order: f.ownedOrder,
    canceledOrder: f.order,
    symbol: "ADAUSDT" })
  assert.equal(result.ok, true)
  assert.equal(result.data.canceledOrder, f.order)
})

test("pauses when registry ownership or stale canonical evidence cannot be proven", async () => {
  const missing = fixture()
  missing.registry.applyUpdate = () => ({ unknown: true })
  assert.equal((await resolveRecoverySellCancellationOrder({ context: missing.context,
    order: missing.ownedOrder,
    canceledOrder: missing.order,
    symbol: "ADAUSDT" })).ok, false)
  const lookup = fixture("OPEN")
  lookup.registry.applyUpdate = () => ({ registry: lookup.registry,
    stale: true,
    unknown: false })
  lookup.registry.getOrder = () => lookup.ownedOrder
  lookup.context.broker.getCanonicalOrder = async () => ({ ok: false,
    errors: [new Error("unavailable")] })
  assert.equal((await resolveRecoverySellCancellationOrder({ context: lookup.context,
    order: lookup.ownedOrder,
    canceledOrder: lookup.order,
    symbol: "ADAUSDT" })).ok, false)
  assert.equal(lookup.calls.some(([kind]) => kind === "pause"), true)
})
