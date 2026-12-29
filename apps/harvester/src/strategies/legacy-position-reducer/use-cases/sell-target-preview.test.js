import assert from "node:assert/strict"
import { test } from "node:test"
import { getLegacyPositionReducerSellTargetPreview } from "./sell-target-preview.js"

function createActiveSell() {
  return {
    status: "OPEN",
    type: "LIMIT",
    originalQuantity: { amount: "60" },
    executedQuantity: { amount: "5" },
    limitPrice: { amount: "12.3" },
  }
}

function createDefaultPlanResult() {
  return {
    ok: true,
    data: {
      sellDecision: {
        decision: { outcome: "SUBMIT" },
        orderIntent: {
          type: "LIMIT",
          price: "12.3",
          quantity: "55",
        },
      },
    },
  }
}

function createDependencies({ calls, refreshResult, planResult, stopResult }) {
  return {
    refreshAccountSnapshot: async (input) => {
      calls.push({
        stage: "refresh",
        input,
      })
      return refreshResult
    },
    getLegacyPositionReducerSellPlan: async (input) => {
      calls.push({
        stage: "plan",
        input,
      })
      return planResult
    },
    latchLegacyPositionReducerStop: async (input) => {
      calls.push({
        stage: "stop",
        input,
      })
      return stopResult
    },
  }
}

function createFixture({
  refreshResult = {
    ok: true,
    data: {},
  },
  planResult = createDefaultPlanResult(),
  stopResult = {
    ok: true,
    data: { durable: true },
  },
} = {}) {
  const calls = []
  const state = {
    cycle: "current-runtime-state",
  }
  return {
    calls,
    activeSell: createActiveSell(),
    order: {
      status: "PARTIALLY_FILLED",
      market: { symbol: "ADAUSDT" },
    },
    state,
    dependencies: createDependencies({
      calls,
      refreshResult,
      planResult,
      stopResult,
    }),
  }
}

test("returns an unchanged target only after refreshed custody and exact remaining-quantity comparison", async () => {
  const fixture = createFixture()
  const result = await getLegacyPositionReducerSellTargetPreview({
    ...fixture,
    symbol: "ADAUSDT",
    traceLprOrder: () => {},
  })
  assert.equal(result.unchanged, true, "Same SELL type, price floor and remaining quantity must preserve active coverage")
  assert.equal(result.accountSnapshotRefreshed, true, "Preview must confirm authoritative custody refresh")
  assert.deepEqual(
    fixture.calls.map(({ stage }) => stage),
    ["refresh", "plan"],
    "Planner must run only after account refresh",
  )
  assert.equal(fixture.calls[1].input.state, fixture.state, "Planner must receive the current runtime state")
})

test("fails closed without invoking the planner when account refresh fails", async () => {
  const failure = {
    ok: false,
    errors: [new Error("custody unavailable")],
  }
  const fixture = createFixture({
    refreshResult: failure,
  })
  const result = await getLegacyPositionReducerSellTargetPreview({
    ...fixture,
    symbol: "ADAUSDT",
    traceLprOrder: () => {},
  })
  assert.equal(result.result, failure, "Refresh failure must be returned unchanged")
  assert.deepEqual(
    fixture.calls.map(({ stage }) => stage),
    ["refresh"],
    "SELL planning must not run on stale custody",
  )
})

test("durably stops when refreshed SELL planning has no eligible replacement", async () => {
  const fixture = createFixture({
    planResult: {
      ok: true,
      data: {
        sellDecision: {
          decision: { outcome: "DEFER" },
        },
      },
    },
  })
  const result = await getLegacyPositionReducerSellTargetPreview({
    ...fixture,
    symbol: "ADAUSDT",
    traceLprOrder: () => {},
  })
  assert.equal(result.result.ok, true, "Ineligible target is safely deferred after durable STOP")
  assert.equal(result.result.data.replacementDeferred, true, "Existing SELL must remain while replacement is deferred")
  assert.equal(fixture.calls[2].stage, "stop", "Ineligible target must latch STOP")
  assert.equal(
    fixture.calls[2].input.reason,
    "SELL_TARGET_NOT_ELIGIBLE",
    "STOP reason must identify the ineligible SELL target",
  )
})

test("fails closed when the ineligible target STOP is not durably acknowledged", async () => {
  const fixture = createFixture({
    planResult: {
      ok: true,
      data: {
        sellDecision: {
          decision: { outcome: "DEFER" },
        },
      },
    },
    stopResult: {
      ok: false,
      errors: [new Error("not durable")],
    },
  })
  const result = await getLegacyPositionReducerSellTargetPreview({
    ...fixture,
    symbol: "ADAUSDT",
    traceLprOrder: () => {},
  })
  assert.equal(result.result.ok, false, "An unacknowledged STOP must remain a failed transition")
})

test("fails closed when the SELL preview ports are unavailable", async () => {
  const fixture = createFixture()
  const result = await getLegacyPositionReducerSellTargetPreview({
    ...fixture,
    dependencies: {},
    symbol: "ADAUSDT",
    traceLprOrder: () => {},
  })
  assert.equal(result.result.ok, false, "Missing account refresh or planner must prevent target preview")
})
