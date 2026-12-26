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
      market: f.market,
    }),
    createCanonicalOrder({
      brokerOrderId: "other",
      market: f.market,
    }),
    createCanonicalOrder({
      side: "BUY",
      market: f.market,
    }),
    createCanonicalOrder({
      status: "UNKNOWN",
      market: f.market,
    }),
  ]
  for (const canonicalOrder of mismatches) {
    assert.equal(isMatchingCanonicalRecoverySellOrder({
      canonicalOrder,
      order: orderWithCanonicalBrokerIdentity,
    }), false, "A mismatched client, broker, side or unresolved status must not match.")
  }
  const wrongBrokerIdentity = {
    ...f.ownedOrder,
    brokerOrderId: "different",
  }
  assert.equal(isMatchingCanonicalRecoverySellOrder({
    canonicalOrder: f.order,
    order: wrongBrokerIdentity,
  }), false, "A broker identity mismatch must be rejected.")
})

test("looks up canonical orders by broker identity before client correlation", async () => {
  const f = fixture()
  const calls = []
  f.context.broker.getCanonicalOrder = async (args) => {
    calls.push(args)
    return {
      ok: true,
      data: f.order,
    }
  }
  const acknowledgedOrder = {
    ...f.ownedOrder,
    brokerOrderId: "broker-1",
  }
  await fetchCanonicalRecoverySellOrder({
    context: f.context,
    order: acknowledgedOrder,
    symbol: "ADAUSDT",
  })
  await fetchCanonicalRecoverySellOrder({
    context: f.context,
    order: f.ownedOrder,
    symbol: "ADAUSDT",
  })
  assert.equal(calls[0].orderId, "broker-1",
    "Acknowledged broker identity must be the preferred lookup key.")
  assert.equal(calls[1].clientOrderId, "client-1",
    "A pending order without broker identity must use its client correlation key.")
})

test("returns a failed lookup when the broker capability is unavailable", async () => {
  const f = fixture()
  const result = await fetchCanonicalRecoverySellOrder({
    context: {},
    order: f.ownedOrder,
    symbol: "ADAUSDT",
  })
  assert.equal(result.ok, false,
    "UNKNOWN Recovery SELL state must fail closed without authoritative broker lookup.")
})

test("applies canonical updates and rejects missing registry or failed broker identity attachment", async () => {
  const f = fixture()
  const applied = await applyCanonicalRecoverySellOrder({
    context: f.context,
    order: f.ownedOrder,
    canonicalOrder: f.order,
    symbol: "ADAUSDT",
  })
  assert.equal(applied.ok, true,
    "A canonical Recovery SELL update must apply when its registered identity is valid.")

  const missing = fixture()
  missing.registry.getOrder = () => undefined
  const missingResult = await applyCanonicalRecoverySellOrder({
    context: missing.context,
    order: missing.ownedOrder,
    canonicalOrder: missing.order,
    symbol: "ADAUSDT",
  })
  assert.equal(missingResult.ok, false,
    "An unregistered Recovery SELL must not be attached to an unrelated order.")

  const attachment = fixture()
  attachment.registry.attachAcknowledgedBrokerOrderId = () => ({})
  const attachmentResult = await applyCanonicalRecoverySellOrder({
    context: attachment.context,
    order: attachment.ownedOrder,
    canonicalOrder: attachment.order,
    symbol: "ADAUSDT",
  })
  assert.equal(attachmentResult.ok, false,
    "A failed canonical broker identity attachment must keep reconciliation unresolved.")
})

test("rejects registry update exceptions and UNKNOWN update results", async () => {
  const thrown = fixture()
  thrown.registry.applyUpdate = () => {
    throw new Error("registry failed")
  }
  const thrownResult = await applyCanonicalRecoverySellOrder({
    context: thrown.context,
    order: thrown.ownedOrder,
    canonicalOrder: thrown.order,
    symbol: "ADAUSDT",
  })
  assert.equal(thrownResult.ok, false,
    "A registry update exception must not be reported as a successful reconciliation.")

  const unknown = fixture()
  unknown.registry.applyUpdate = () => ({ unknown: true })
  const unknownResult = await applyCanonicalRecoverySellOrder({
    context: unknown.context,
    order: unknown.ownedOrder,
    canonicalOrder: unknown.order,
    symbol: "ADAUSDT",
  })
  assert.equal(unknownResult.ok, false,
    "An UNKNOWN registry update must keep the Recovery SELL unresolved.")
})

test("reconciles UNKNOWN orders only from authoritative matching broker state", async () => {
  const f = fixture()
  const result = await reconcileUnknownRecoverySellOrder({
    context: f.context,
    order: f.ownedOrder,
    symbol: "ADAUSDT",
  })
  assert.equal(result.ok, true,
    "A matching authoritative broker order must resolve the UNKNOWN order.")
  assert.equal(result.data.order, f.order,
    "The reconciled result must return the exact canonical broker order.")
  assert.equal(f.context.state.registry, f.registry,
    "Canonical reconciliation must preserve the original registry boundary.")

  const mismatch = fixture()
  mismatch.context.broker.getCanonicalOrder = async () => ({
    ok: true,
    data: createCanonicalOrder({
      clientOrderId: "other",
      market: mismatch.market,
    }),
  })
  const mismatchResult = await reconcileUnknownRecoverySellOrder({
    context: mismatch.context,
    order: mismatch.ownedOrder,
    symbol: "ADAUSDT",
  })
  assert.equal(mismatchResult.ok, false,
    "A broker response with another client identity must be rejected.")

  const unavailable = fixture()
  unavailable.context.broker.getCanonicalOrder = undefined
  const unavailableResult = await reconcileUnknownRecoverySellOrder({
    context: unavailable.context,
    order: unavailable.ownedOrder,
    symbol: "ADAUSDT",
  })
  assert.equal(unavailableResult.ok, false,
    "Missing authoritative lookup must leave the order unresolved.")
})

test("requires matching strategy ownership and capabilities for UNKNOWN reconciliation", () => {
  const f = fixture()
  assert.equal(canReconcileUnknownRecoverySell({
    context: f.context,
    order: f.ownedOrder,
    strategyId: "RS_recoverySeller",
  }), true, "The owning LPR strategy may reconcile its registered Recovery SELL.")
  assert.equal(canReconcileUnknownRecoverySell({
    context: f.context,
    order: f.ownedOrder,
    strategyId: "CG_coinGrabber",
  }), false, "Another strategy must not reconcile the LPR-owned Recovery SELL.")
  assert.equal(canReconcileUnknownRecoverySell({
    context: f.context,
    order: f.ownedOrder,
  }), false, "Reconciliation must require an explicit strategy identity.")
  assert.equal(canReconcileUnknownRecoverySell({
    context: {},
    order: f.ownedOrder,
    strategyId: "RS_recoverySeller",
  }), false, "Reconciliation must fail closed when broker capabilities are absent.")
  assert.equal(canReconcileUnknownRecoverySell({
    context: f.context,
    order: f.ownedOrder,
    allowUnknownOrderReconciliation: () => true,
  }), true, "An explicit owning-workflow capability may authorize reconciliation.")
})
