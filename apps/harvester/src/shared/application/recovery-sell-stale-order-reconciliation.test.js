import assert from "node:assert/strict"
import test from "node:test"
import { resolveRecoverySellCancellationOrder } from "./recovery-sell-stale-order-reconciliation.js"
import {
  createCanonicalOrder,
  fixture,
} from "../../../test/fixtures/recovery-sell-test-fixtures.js"

test("accepts current cancellation updates and the latest registered terminal state", async () => {
  const current = fixture("CANCELED")
  const accepted = await resolveRecoverySellCancellationOrder({
    context: current.context,
    order: current.ownedOrder,
    canceledOrder: current.order,
    symbol: "ADAUSDT",
  })
  assert.equal(accepted.ok, true)
  assert.equal(accepted.data.canceledOrder, current.order)

  const stale = fixture("CANCELED")
  const latest = createCanonicalOrder({
    status: "FILLED",
    market: stale.market,
  })
  stale.registry.applyUpdate = () => ({
    registry: stale.registry,
    stale: true,
    unknown: false,
  })
  stale.registry.getOrder = () => latest
  const terminal = await resolveRecoverySellCancellationOrder({
    context: stale.context,
    order: stale.ownedOrder,
    canceledOrder: stale.order,
    symbol: "ADAUSDT",
  })
  assert.equal(terminal.ok, true)
  assert.equal(terminal.data.canceledOrder, latest)
})

test("fails closed for unknown cancellation identity and failed canonical lookup", async () => {
  const unknown = fixture()
  unknown.registry.applyUpdate = () => ({ unknown: true })
  const unknownResult = await resolveRecoverySellCancellationOrder({
    context: unknown.context,
    order: unknown.ownedOrder,
    canceledOrder: unknown.order,
    symbol: "ADAUSDT",
  })
  assert.equal(unknownResult.ok, false)
  assert.equal(unknown.calls.some(([kind]) => kind === "pause"), true)

  const failed = fixture()
  let updateCount = 0
  failed.registry.applyUpdate = () => {
    updateCount += 1
    return {
      registry: failed.registry,
      stale: true,
      unknown: false,
    }
  }
  failed.registry.getOrder = () => failed.ownedOrder
  failed.context.broker.getCanonicalOrder = async () => ({
    ok: false,
    errors: [new Error("lookup unavailable")],
  })
  const failedResult = await resolveRecoverySellCancellationOrder({
    context: failed.context,
    order: failed.ownedOrder,
    canceledOrder: failed.order,
    symbol: "ADAUSDT",
  })
  assert.equal(failedResult.ok, false)
  assert.equal(updateCount, 1)
})

test("reconciles stale responses to terminal canonical state", async () => {
  const reconciled = fixture("CANCELED")
  let updates = 0
  reconciled.registry.applyUpdate = () => {
    updates += 1
    return updates === 1
      ? {
        registry: reconciled.registry,
        stale: true,
        unknown: false,
      }
      : {
        registry: reconciled.registry,
        stale: false,
        unknown: false,
      }
  }
  reconciled.registry.getOrder = () => reconciled.ownedOrder
  const result = await resolveRecoverySellCancellationOrder({
    context: reconciled.context,
    order: reconciled.ownedOrder,
    canceledOrder: reconciled.order,
    symbol: "ADAUSDT",
  })
  assert.equal(result.ok, true)
  assert.equal(result.data.canceledOrder.status, "CANCELED")
  assert.equal(updates, 2)
})

test("rejects mismatched canonical identity", async () => {
  const mismatch = fixture("CANCELED")
  let mismatchUpdates = 0
  mismatch.registry.applyUpdate = () => {
    mismatchUpdates += 1
    return mismatchUpdates === 1
      ? {
        registry: mismatch.registry,
        stale: true,
        unknown: false,
      }
      : {
        registry: mismatch.registry,
        stale: false,
        unknown: false,
      }
  }
  mismatch.registry.getOrder = () => mismatch.ownedOrder
  mismatch.context.broker.getCanonicalOrder = async () => ({
    ok: true,
    data: createCanonicalOrder({
      clientOrderId: "other",
      market: mismatch.market,
    }),
  })
  const result = await resolveRecoverySellCancellationOrder({
    context: mismatch.context,
    order: mismatch.ownedOrder,
    canceledOrder: mismatch.order,
    symbol: "ADAUSDT",
  })
  assert.equal(result.ok, false)
})

test("rejects a stale cancellation that remains non-terminal", async () => {
  const nonTerminal = fixture("OPEN")
  let updates = 0
  nonTerminal.registry.applyUpdate = () => {
    updates += 1
    return updates === 1
      ? {
        registry: nonTerminal.registry,
        stale: true,
        unknown: false,
      }
      : {
        registry: nonTerminal.registry,
        stale: false,
        unknown: false,
      }
  }
  nonTerminal.registry.getOrder = () => nonTerminal.ownedOrder
  const result = await resolveRecoverySellCancellationOrder({
    context: nonTerminal.context,
    order: nonTerminal.ownedOrder,
    canceledOrder: nonTerminal.order,
    symbol: "ADAUSDT",
  })
  assert.equal(result.ok, false)
})
