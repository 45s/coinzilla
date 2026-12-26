import assert from "node:assert/strict"
import { test } from "node:test"

import {
  deferLegacyPositionReducerBuyReconciliation,
  handleUnreconciledLegacyPositionReducerSell,
  isTerminalLegacyPositionReducerOrderStatus,
  validateSingleActiveLegacyPositionReducerSell,
} from "./create-unknown-sell-reconciliation-workflow.js"

function makeOrder({ clientOrderId, side = "SELL", status = "OPEN" } = {}) {
  return {
    clientOrderId,
    brokerOrderId: `broker-${clientOrderId}`,
    market: {
      id: "ada-market",
      symbol: "ADAUSDT",
    },
    side,
    status,
  }
}

function makeDependencies({ activeSells, reconciliation } = {}) {
  const calls = []
  const ownership = {
    strategyId: "legacy-position-reducer",
    positionId: "position-1",
    cycleId: "cycle-1",
  }
  const state = {
    registry: {
      getOwnership: () => ownership,
      getActiveOrders: () => activeSells,
    },
    reconciledTerminalOrderClientIds: new Set(),
  }
  return {
    calls,
    dependencies: {
      state,
      pause: async (event) => calls.push({
        type: "pause",
        ...event,
      }),
      cancelAndReconcileRecoverySells: reconciliation,
    },
  }
}

test("fails closed when an UNKNOWN active SELL has no canonical reconciliation boundary", async () => {
  const buyOrder = makeOrder({
    clientOrderId: "buy-1",
    side: "BUY",
    status: "PARTIALLY_FILLED",
  })
  const unknownSell = makeOrder({
    clientOrderId: "sell-1",
    status: "UNKNOWN",
  })
  const fixture = makeDependencies({ activeSells: [unknownSell] })

  const result = await validateSingleActiveLegacyPositionReducerSell({
    dependencies: fixture.dependencies,
    order: buyOrder,
    symbol: "ADAUSDT",
  })

  assert.equal(result.result.ok, false, "An UNKNOWN SELL must not be accepted when canonical reconciliation is unavailable.")
  assert.equal(result.result.failure.stage, "RS_SELL_UNKNOWN_RECONCILIATION", "The failure must identify the UNKNOWN SELL reconciliation boundary.")
  assert.equal(fixture.calls.some((call) => call.type === "pause"), true, "Failure to resolve UNKNOWN SELL status must pause the affected market.")
})

test("fails closed when more than one active SELL belongs to the same Legacy Position Reducer Position", async () => {
  const buyOrder = makeOrder({
    clientOrderId: "buy-1",
    side: "BUY",
    status: "PARTIALLY_FILLED",
  })
  const fixture = makeDependencies({
    activeSells: [
      makeOrder({
        clientOrderId: "sell-1",
        status: "OPEN",
      }),
      makeOrder({
        clientOrderId: "sell-2",
        status: "PARTIALLY_FILLED",
      }),
    ],
  })

  const result = await validateSingleActiveLegacyPositionReducerSell({
    dependencies: fixture.dependencies,
    order: buyOrder,
    symbol: "ADAUSDT",
  })

  assert.equal(result.result.ok, false)
  assert.equal(result.result.failure.stage, "RS_SINGLE_ACTIVE_SELL_INVARIANT", "Multiple active SELLs must fail the Position-scoped single-active-SELL invariant.")
  assert.equal(fixture.calls.some((call) => call.type === "pause"), true)
})

test("classifies terminal Legacy Position Reducer order states explicitly", () => {
  assert.equal(isTerminalLegacyPositionReducerOrderStatus("CANCELED"), true, "CANCELED must be recognized as a terminal Legacy Position Reducer order state.")
  assert.equal(isTerminalLegacyPositionReducerOrderStatus("FILLED"), true, "FILLED must be recognized as a terminal Legacy Position Reducer order state.")
  assert.equal(isTerminalLegacyPositionReducerOrderStatus("EXPIRED"), true, "EXPIRED must be recognized as a terminal order state.")
  assert.equal(isTerminalLegacyPositionReducerOrderStatus("REJECTED"), true, "REJECTED must be recognized as a terminal order state.")
  assert.equal(isTerminalLegacyPositionReducerOrderStatus("PARTIALLY_FILLED"), false, "PARTIALLY_FILLED must not be classified as terminal.")
  assert.equal(isTerminalLegacyPositionReducerOrderStatus("OPEN"), false, "OPEN must not be classified as a terminal order state.")
})

test("pauses the affected market when canonical reconciliation of an UNKNOWN SELL fails", async () => {
  const buyOrder = makeOrder({
    clientOrderId: "buy-1",
    side: "BUY",
    status: "PARTIALLY_FILLED",
  })
  const unknownSell = makeOrder({
    clientOrderId: "sell-1",
    status: "UNKNOWN",
  })
  let reconciliationRequest
  const fixture = makeDependencies({
    activeSells: [unknownSell],
    reconciliation: async (request) => {
      reconciliationRequest = request
      return {
        ok: false,
        errors: [new Error("Canonical REST reconciliation is unavailable.")],
      }
    },
  })

  const result = await validateSingleActiveLegacyPositionReducerSell({
    dependencies: fixture.dependencies,
    order: buyOrder,
    symbol: "ADAUSDT",
  })

  assert.equal(result.result.ok, false)
  assert.equal(result.result.failure.stage, "RS_SELL_UNKNOWN_RECONCILIATION")
  assert.equal(result.result.failure.retryable, true)
  assert.deepEqual(reconciliationRequest, {
    symbol: "ADAUSDT",
    marketId: "ada-market",
    strategyId: "legacy-position-reducer",
    positionId: "position-1",
    cycleId: "cycle-1",
    reconcileOnly: true,
  })
  assert.equal(
    fixture.calls.some((call) =>
      call.type === "pause" && call.reason === "RS_SELL_UNKNOWN_RECONCILIATION_FAILED"),
    true,
    "A failed canonical lookup must pause the affected market while the SELL remains UNKNOWN.",
  )
})

test("handles an unreconciled terminal SELL by pausing its affected market", async () => {
  const fixture = makeDependencies({
    activeSells: [],
  })
  const result = await handleUnreconciledLegacyPositionReducerSell({
    state: fixture.dependencies.state,
    pause: fixture.dependencies.pause,
    order: makeOrder({
      clientOrderId: "sell-terminal",
      status: "CANCELED",
    }),
    symbol: "ADAUSDT",
  })

  assert.equal(result.ok, false)
  assert.equal(result.failure.stage, "RS_TERMINAL_SELL_RECONCILIATION")
  assert.equal(
    fixture.calls.some((call) =>
      call.type === "pause" && call.reason === "RS_TERMINAL_SELL_RECONCILIATION_MISSING"),
    true,
  )
})

test("does not pause a terminal SELL after its canonical reconciliation has been committed", async () => {
  const fixture = makeDependencies({
    activeSells: [],
  })
  fixture.dependencies.state.reconciledTerminalOrderClientIds.add("sell-terminal")

  const result = await handleUnreconciledLegacyPositionReducerSell({
    state: fixture.dependencies.state,
    pause: fixture.dependencies.pause,
    order: makeOrder({
      clientOrderId: "sell-terminal",
      status: "FILLED",
    }),
    symbol: "ADAUSDT",
  })

  assert.equal(result, null)
  assert.equal(fixture.calls.length, 0)
})

test("defers BUY reconciliation without mutating the SELL lifecycle", () => {
  const state = {
    deferredEvaluations: new Set(),
  }
  const order = makeOrder({
    clientOrderId: "buy-deferred",
    side: "BUY",
    status: "PARTIALLY_FILLED",
  })

  const result = deferLegacyPositionReducerBuyReconciliation({
    state,
    order,
    symbol: "ADAUSDT",
  })

  assert.equal(result.ok, true)
  assert.equal(result.data.recoveryReplacementDeferred, true)
  assert.equal(result.data.recoverySellReplanPending, true)
  assert.equal(state.deferredEvaluations.has("ADAUSDT"), true)
})
