import assert from "node:assert/strict"
import test from "node:test"
import {
  applyCanonicalRecoverySellOrder,
  canReconcileUnknownRecoverySell,
  fetchCanonicalRecoverySellOrder,
  isMatchingCanonicalRecoverySellOrder,
  reconcileUnknownRecoverySellOrder,
} from "./recovery-sell-canonical-order.js"
import {
  createCanonicalOrder,
  fixture,
} from "../../../test/fixtures/recovery-sell-test-fixtures.js"

test("matches only canonical Recovery SELL identity", () => {
  const f = fixture()
  assert.equal(isMatchingCanonicalRecoverySellOrder({
    canonicalOrder: f.order,
    order: f.ownedOrder,
  }), true, "The canonical SELL must match its original client and market identity.")

  const orderWithCanonicalBrokerIdentity = {
    ...f.ownedOrder,
    brokerOrderId: "broker-1",
  }
  const mismatches = [
    {},
    createCanonicalOrder({
     clientOrderId: "other",
    market: f.market 
  }),
    createCanonicalOrder({
     brokerOrderId: "other",
    market: f.market 
  }),
    createCanonicalOrder({
     side: "BUY",
    market: f.market 
  }),
    createCanonicalOrder({
     status: "UNKNOWN",
    market: f.market 
  }),
  ]
  for (const canonicalOrder of mismatches) {
    assert.equal(isMatchingCanonicalRecoverySellOrder({
      canonicalOrder,
      order: orderWithCanonicalBrokerIdentity,
    }), false, "A wrong client, broker, side, or unresolved status must not match the owned SELL.")
  }
  assert.equal(isMatchingCanonicalRecoverySellOrder({
    canonicalOrder: f.order,
    order: {
      ...f.ownedOrder,
      brokerOrderId: "different",
    },
  }), false, "A canonical broker ID that differs from the acknowledged identity must be rejected.")
})

test("looks up canonical orders by broker or client identity and handles unavailable or thrown lookup", async () => {
  const f = fixture()
  const calls = []
  f.context.broker.getCanonicalOrder = async (args) => {
    calls.push(args)
    return {
     ok: true,
      data: f.order 
  }
  }
  await fetchCanonicalRecoverySellOrder({
    context: f.context,
    order: { ...f.ownedOrder,
      brokerOrderId: "broker-1" },
    symbol: "ADAUSDT",
  })
  await fetchCanonicalRecoverySellOrder({
     context: f.context,
    order: f.ownedOrder,
    symbol: "ADAUSDT" 
  })
  assert.equal(calls[0].orderId, "broker-1")
  assert.equal(calls[1].clientOrderId, "client-1")
  assert.equal((await fetchCanonicalRecoverySellOrder({
    context: {},
    order: f.ownedOrder,
    symbol: "ADAUSDT",
  })).ok, false)
  f.context.broker.getCanonicalOrder = async () => { throw new Error("lookup failed") }
  assert.equal((await fetchCanonicalRecoverySellOrder({
    context: f.context,
    order: f.ownedOrder,
    symbol: "ADAUSDT",
  })).ok, false)
})

test("applies canonical updates and rejects missing registry, failed attachment and update exceptions", async () => {
  const f = fixture()
  assert.equal((await applyCanonicalRecoverySellOrder({
    context: f.context,
    order: f.ownedOrder,
    canonicalOrder: f.order,
    symbol: "ADAUSDT",
  })).ok, true)
  const missing = fixture()
  missing.registry.getOrder = () => undefined
  assert.equal((await applyCanonicalRecoverySellOrder({
    context: missing.context,
    order: missing.ownedOrder,
    canonicalOrder: missing.order,
    symbol: "ADAUSDT",
  })).ok, false)
  const attachment = fixture()
  attachment.registry.attachAcknowledgedBrokerOrderId = () => ({})
  assert.equal((await applyCanonicalRecoverySellOrder({
    context: attachment.context,
    order: attachment.ownedOrder,
    canonicalOrder: attachment.order,
    symbol: "ADAUSDT",
  })).ok, false)
  const thrown = fixture()
  thrown.registry.applyUpdate = () => { throw new Error("registry failed") }
  assert.equal((await applyCanonicalRecoverySellOrder({
    context: thrown.context,
    order: thrown.ownedOrder,
    canonicalOrder: thrown.order,
    symbol: "ADAUSDT",
  })).ok, false)
  const unknown = fixture()
  unknown.registry.applyUpdate = () => ({
     unknown: true 
  })
  assert.equal((await applyCanonicalRecoverySellOrder({
    context: unknown.context,
    order: unknown.ownedOrder,
    canonicalOrder: unknown.order,
    symbol: "ADAUSDT",
  })).ok, false)
})

test("reconciles UNKNOWN orders and validates strategy ownership and authoritative lookup", async () => {
  const f = fixture()
  assert.equal((await reconcileUnknownRecoverySellOrder({
    context: f.context,
    order: f.ownedOrder,
    symbol: "ADAUSDT",
  })).ok, true)
  const mismatch = fixture()
  mismatch.context.broker.getCanonicalOrder = async () => ({
    ok: true,
    data: createCanonicalOrder({
     clientOrderId: "other",
      market: mismatch.market 
  }),
  })
  assert.equal((await reconcileUnknownRecoverySellOrder({
    context: mismatch.context,
    order: mismatch.ownedOrder,
    symbol: "ADAUSDT",
  })).ok, false)
  const unavailable = fixture()
  unavailable.context.broker.getCanonicalOrder = undefined
  assert.equal((await reconcileUnknownRecoverySellOrder({
    context: unavailable.context,
    order: unavailable.ownedOrder,
    symbol: "ADAUSDT",
  })).ok, false)
  assert.equal(canReconcileUnknownRecoverySell({
    context: f.context,
    order: f.ownedOrder,
    strategyId: "RS_recoverySeller",
  }), true)
  assert.equal(canReconcileUnknownRecoverySell({
    context: f.context,
    order: f.ownedOrder,
    strategyId: "CG_coinGrabber",
  }), false)
  assert.equal(canReconcileUnknownRecoverySell({
     context: f.context,
    order: f.ownedOrder 
  }), false)
  assert.equal(canReconcileUnknownRecoverySell({
    context: {},
    order: f.ownedOrder,
    strategyId: "RS_recoverySeller",
  }), false)
  assert.equal(canReconcileUnknownRecoverySell({
    context: f.context,
    order: f.ownedOrder,
    allowUnknownOrderReconciliation: () => true,
  }), true)
})
