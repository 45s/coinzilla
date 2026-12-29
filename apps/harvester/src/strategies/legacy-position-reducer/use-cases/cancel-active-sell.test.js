import assert from "node:assert/strict"
import { test } from "node:test"
import { cancelActiveLegacyPositionReducerSell } from "./cancel-active-sell.js"

function createOrder() {
  return {
    clientOrderId: "lpr-sell-1",
    brokerOrderId: "broker-sell-1",
    market: {
      id: "ada-market",
      symbol: "ADAUSDT",
    },
  }
}

function createState() {
  return {
    registry: {
      getOwnership: () => ({
        positionId: "position-1",
        cycleId: "cycle-1",
      }),
    },
    replacementIntents: new Set(),
  }
}

function createFixture({
  cancellationResult = {
    ok: true,
    data: { canceled: 1 },
  },
  refreshResult = {
    ok: true,
    data: {},
  },
} = {}) {
  const calls = []
  const state = createState()
  const dependencies = {
    state,
    cancelAndReconcileRecoverySells: async (input) => {
      calls.push({
        stage: "cancel",
        input,
      })
      return cancellationResult
    },
    refreshAccountSnapshot: async (input) => {
      calls.push({
        stage: "refresh",
        input,
      })
      return refreshResult
    },
  }
  return {
    calls,
    order: createOrder(),
    state,
    dependencies,
  }
}

test("cancels the owned SELL, refreshes custody, then releases the replacement intent", async () => {
  const fixture = createFixture()
  const result = await cancelActiveLegacyPositionReducerSell({
    ...fixture,
    symbol: "ADAUSDT",
    traceLprOrder: () => {},
  })
  assert.equal(result, undefined, "Confirmed cancellation and custody refresh should complete without a deferred result")
  assert.deepEqual(
    fixture.calls.map(({ stage }) => stage),
    ["cancel", "refresh"],
    "Custody refresh must follow canonical cancellation reconciliation",
  )
  assert.equal(fixture.calls[0].input.positionId, "position-1", "Cancellation must remain Position-scoped")
  assert.equal(fixture.calls[0].input.cycleId, "cycle-1", "Cancellation must remain cycle-scoped")
  assert.equal(
    fixture.calls[0].input.strategyId,
    "legacy-position-reducer",
    "Cancellation must use canonical LPR ownership",
  )
  assert.equal(
    fixture.calls[1].input.reason,
    "LPR_SELL_RECONCILED",
    "Custody refresh must identify the reconciled SELL",
  )
  assert.equal(
    fixture.state.replacementIntents.has("ADAUSDT"),
    false,
    "Replacement intent is released only after refresh succeeds",
  )
})

test("retains replacement intent and defers when cancellation reconciliation is unresolved", async () => {
  const fixture = createFixture({
    cancellationResult: {
      ok: true,
      data: { deferred: true },
    },
  })
  fixture.state.replacementIntents.add("ADAUSDT")
  const result = await cancelActiveLegacyPositionReducerSell({
    ...fixture,
    symbol: "ADAUSDT",
    traceLprOrder: () => {},
  })
  assert.equal(result.data.replacementDeferred, true, "Unresolved cancellation must defer replacement")
  assert.equal(result.data.reevaluate, false, "Deferred cancellation must not trigger immediate reevaluation")
  assert.equal(fixture.calls.length, 1, "Custody refresh must wait for terminal cancellation reconciliation")
  assert.equal(fixture.state.replacementIntents.has("ADAUSDT"), true, "Replacement intent must remain reserved")
})

test("preserves the replacement intent when cancellation fails", async () => {
  const failure = {
    ok: false,
    errors: [new Error("cancel failed")],
  }
  const fixture = createFixture({
    cancellationResult: failure,
  })
  fixture.state.replacementIntents.add("ADAUSDT")
  const result = await cancelActiveLegacyPositionReducerSell({
    ...fixture,
    symbol: "ADAUSDT",
    traceLprOrder: () => {},
  })
  assert.equal(result.ok, false, "Failed cancellation must be returned as a failed transition")
  assert.equal(fixture.calls.length, 1, "Failed cancellation must not refresh custody")
  assert.equal(fixture.state.replacementIntents.has("ADAUSDT"), true, "Failed cancellation must retain replacement reservation")
})

test("preserves replacement intent when post-cancellation custody refresh fails", async () => {
  const failure = {
    ok: false,
    errors: [new Error("refresh failed")],
  }
  const fixture = createFixture({
    refreshResult: failure,
  })
  fixture.state.replacementIntents.add("ADAUSDT")
  const result = await cancelActiveLegacyPositionReducerSell({
    ...fixture,
    symbol: "ADAUSDT",
    traceLprOrder: () => {},
  })
  assert.equal(result, failure, "Custody refresh failure must remain the returned failure")
  assert.equal(
    fixture.state.replacementIntents.has("ADAUSDT"),
    true,
    "Replacement reservation must remain until custody is refreshed",
  )
})
