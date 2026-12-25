import assert from "node:assert/strict"
import test from "node:test"
import {
  completeConservativeFilledRecoverySell,
  markConservativeRecoverySellPending,
} from "./complete-filled-recovery-sell.js"

function createCompletionContext({ completion } = {}) {
  const symbol = "ADAUSDT"
  const order = {
    brokerOrderId: "broker-order-1",
    market: { id: symbol },
  }
  const publishedEvents = []
  const pauses = []
  const state = {
    completedRecoverySellSymbols: new Set([symbol]),
    completedRecoverySellOrdersBySymbol: new Map([[symbol, order]]),
    trailingBuy: new Map(),
    replacementIntents: new Set([symbol]),
    sellExecutionTotals: new Map([["broker-order-1", { quantity: "1" }]]),
  }
  const context = {
    state,
    pairs: {
      [symbol]: {
        keepQuantity: "0.01",
        minProfit: "0.01",
      },
    },
    assertReconciledSellExecution: () => undefined,
    completeRecoveryCycle: async () => completion,
    publishRecoveryCycleNotCompleted: () => undefined,
    pause: async (details) => pauses.push(details),
    eventPublisher: {
      publish: (event) => {
        publishedEvents.push(event)
        return { ok: true }
      },
    },
  }
  return {
    context,
    order,
    pauses,
    publishedEvents,
    state,
    symbol,
  }
}

test("marks a Conservative recovery SELL replacement intent in strategy-owned state", () => {
  const context = { state: {} }

  markConservativeRecoverySellPending({
    context,
    symbol: "ADAUSDT",
  })

  assert.deepEqual(
    [...context.state.replacementIntents],
    ["ADAUSDT"],
    "The Conservative strategy must own the pending recovery SELL replacement marker.",
  )
})

test("completes a reconciled Conservative recovery SELL cycle and publishes its lifecycle event", async () => {
  const fixture = createCompletionContext({
    completion: {
      ok: true,
      data: {
        eligible: true,
        freeQuantity: "0.01",
        realizedNetProfit: "0.02",
      },
    },
  })

  const result = await completeConservativeFilledRecoverySell({
    context: fixture.context,
    order: fixture.order,
    symbol: fixture.symbol,
  })

  assert.equal(result.ok, true, "A fully reconciled and profitable recovery SELL must complete successfully.")
  assert.equal(result.data.completed, true, "The completion result must identify an eligible recovery cycle.")
  assert.equal(fixture.publishedEvents.length, 1, "An eligible recovery cycle must publish exactly one completion event.")
  assert.equal(fixture.publishedEvents[0].name, "recovery.cycle_completed", "The event must use the canonical recovery-cycle completion name.")
  assert.equal(fixture.state.completedRecoverySellSymbols.has(fixture.symbol), false, "Completed-cycle markers must be cleared after publication.")
  assert.equal(fixture.state.completedRecoverySellOrdersBySymbol.has(fixture.symbol), false, "The completed SELL order marker must be cleared.")
  assert.equal(fixture.state.trailingBuy.get(fixture.symbol), true, "A completed recovery cycle must restore trailing BUY eligibility.")
  assert.equal(fixture.state.replacementIntents.has(fixture.symbol), false, "The pending replacement intent must be cleared.")
  assert.equal(fixture.state.sellExecutionTotals.has(fixture.order.brokerOrderId), false, "The completed SELL execution accumulator must be cleared.")
})

test("keeps Conservative recovery blocked when terminal SELL execution is not reconciled", async () => {
  const fixture = createCompletionContext({
    completion: {
      ok: true,
      data: {
        eligible: true,
        freeQuantity: "0.01",
        realizedNetProfit: "0.02",
      },
    },
  })
  fixture.context.assertReconciledSellExecution = () => {
    throw new Error("SELL execution is incomplete")
  }

  const result = await completeConservativeFilledRecoverySell({
    context: fixture.context,
    order: fixture.order,
    symbol: fixture.symbol,
  })

  assert.equal(result.ok, false, "Incomplete terminal SELL execution must fail closed.")
  assert.equal(fixture.pauses[0].reason, "RECOVERY_SELL_FILL_RECONCILIATION_FAILED", "The affected market must be paused with the reconciliation failure reason.")
  assert.equal(fixture.publishedEvents.length, 0, "A failed reconciliation must not publish cycle completion.")
  assert.equal(fixture.state.completedRecoverySellSymbols.has(fixture.symbol), true, "Unresolved completion markers must remain available for recovery.")
})
