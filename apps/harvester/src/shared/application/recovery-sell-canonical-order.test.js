import assert from "node:assert/strict"
import test from "node:test"
import { CanonicalOrder } from "@coinzilla/entities"
import { recoverySellFailure,
  rejectUnknownRecoverySellOrder,
  fetchCanonicalRecoverySellOrder,
  isMatchingCanonicalRecoverySellOrder,
  applyCanonicalRecoverySellOrder,
  reconcileUnknownRecoverySellOrder,
  canReconcileUnknownRecoverySell } from "./recovery-sell-canonical-order.js"
import { fixture } from "../../../test/fixtures/recovery-sell-test-fixtures.js"

test("matches only canonical identity, market, side and non-UNKNOWN status", () => {
  const f = fixture()
  assert.equal(isMatchingCanonicalRecoverySellOrder({ canonicalOrder: f.order,
    order: f.ownedOrder }), true)
  for (const canonicalOrder of [null, { ...f.order }, new CanonicalOrder({ ...f.order,
    status: "UNKNOWN" }), new CanonicalOrder({ ...f.order,
    clientOrderId: "other" }), new CanonicalOrder({ ...f.order,
    side: "BUY" })]) {
    assert.equal(isMatchingCanonicalRecoverySellOrder({ canonicalOrder,
      order: f.ownedOrder }), false)
  }
})

test("fetches canonical orders by broker ID or client ID and returns lookup failures", async () => {
  const f = fixture()
  const calls = []
  f.context.broker.getCanonicalOrder = async (args) => { calls.push(args); return { ok: true,
    data: f.order } }
  await fetchCanonicalRecoverySellOrder({ context: f.context,
    order: { ...f.ownedOrder,
    brokerOrderId: "broker-1" },
    symbol: "ADAUSDT" })
  await fetchCanonicalRecoverySellOrder({ context: f.context,
    order: f.ownedOrder,
    symbol: "ADAUSDT" })
  assert.equal(calls[0].orderId, "broker-1")
  assert.equal(calls[1].clientOrderId, "client-1")
  assert.equal((await fetchCanonicalRecoverySellOrder({ context: {},
    order: f.ownedOrder,
    symbol: "ADAUSDT" })).ok, false)
  f.context.broker.getCanonicalOrder = async () => { throw new Error("lookup failed") }
  assert.equal((await fetchCanonicalRecoverySellOrder({ context: f.context,
    order: f.ownedOrder,
    symbol: "ADAUSDT" })).ok, false)
})

test("applies canonical order updates and fails closed on registry or broker identity failures", async () => {
  const f = fixture()
  assert.equal(applyCanonicalRecoverySellOrder({ context: f.context,
    order: f.ownedOrder,
    canonicalOrder: f.order,
    symbol: "ADAUSDT" }).ok, true)
  const missing = fixture()
  missing.registry.getOrder = () => undefined
  assert.equal((await applyCanonicalRecoverySellOrder({ context: missing.context,
    order: missing.ownedOrder,
    canonicalOrder: missing.order,
    symbol: "ADAUSDT" })).ok, false)
  const attachment = fixture()
  attachment.registry.attachAcknowledgedBrokerOrderId = () => ({ applied: false })
  assert.equal((await applyCanonicalRecoverySellOrder({ context: attachment.context,
    order: attachment.ownedOrder,
    canonicalOrder: attachment.order,
    symbol: "ADAUSDT" })).ok, false)
  const thrown = fixture()
  thrown.registry.applyUpdate = () => { throw new Error("registry failed") }
  assert.equal((await applyCanonicalRecoverySellOrder({ context: thrown.context,
    order: thrown.ownedOrder,
    canonicalOrder: thrown.order,
    symbol: "ADAUSDT" })).ok, false)
})

test("reconciles UNKNOWN orders and preserves rejection evidence and strategy scope", async () => {
  const f = fixture()
  assert.equal((await reconcileUnknownRecoverySellOrder({ context: f.context,
    order: f.ownedOrder,
    symbol: "ADAUSDT" })).ok, true)
  const mismatch = fixture()
  mismatch.context.broker.getCanonicalOrder = async () => ({ ok: true,
    data: { ...mismatch.order,
    clientOrderId: "other" } })
  assert.equal((await reconcileUnknownRecoverySellOrder({ context: mismatch.context,
    order: mismatch.ownedOrder,
    symbol: "ADAUSDT" })).ok, false)
  const rejected = fixture()
  const failure = await rejectUnknownRecoverySellOrder({ context: rejected.context,
    order: rejected.ownedOrder,
    symbol: "ADAUSDT",
    error: new Error("unknown") })
  assert.equal(failure.ok, false)
  assert.deepEqual(rejected.calls.map(([kind]) => kind), ["failed", "pause"])
  assert.equal(recoverySellFailure({ error: new Error("failure") }).ok, false)
})

test("requires matching ownership and authoritative reconciliation before UNKNOWN recovery", () => {
  const f = fixture()
  assert.equal(canReconcileUnknownRecoverySell({ context: f.context,
    order: f.ownedOrder,
    strategyId: "RS_recoverySeller" }), true)
  assert.equal(canReconcileUnknownRecoverySell({ context: f.context,
    order: f.ownedOrder,
    strategyId: "CG_coinGrabber" }), false)
  assert.equal(canReconcileUnknownRecoverySell({ context: f.context,
    order: f.ownedOrder }), false)
  assert.equal(canReconcileUnknownRecoverySell({ context: f.context,
    order: f.ownedOrder,
    allowUnknownOrderReconciliation: () => true }), true)
})
