import assert from "node:assert/strict"
import { test } from "node:test"
import { handleTerminalPartialBuy } from "./handle-terminal-partial-buy.js"

function createFixture({
  recoveryMode = false,
  stopping = false,
  stopResult = {
    ok: true,
    data: { durable: true },
  },
  withStop = true,
} = {}) {
  const calls = []
  const state = {
    shutdownRecoveryReplanSymbols: new Set(),
    deferredEvaluations: new Set(),
  }
  const latchStop = async (input) => {
    calls.push({
      stage: "stop",
      input,
    })
    return stopResult
  }
  const dependencies = {
    state,
    isStopping: () => stopping,
    ...(withStop ? { latchLegacyPositionReducerStop: latchStop } : {}),
  }
  const order = {
    side: "BUY",
    status: "CANCELED",
    executedQuantity: { amount: "2" },
    clientOrderId: "buy-partial",
  }
  const handleBuyFill = async (input) => {
    calls.push({
      stage: "replan",
      input,
    })
    return {
      ok: true,
      data: { recoverySellRecalculationScheduled: true },
    }
  }
  return {
    calls,
    state,
    dependencies,
    order,
    handleBuyFill,
    recoveryMode,
  }
}

test("ignores non-terminal or unfilled BUY orders", async () => {
  const fixture = createFixture()
  const nonTerminal = await handleTerminalPartialBuy({
    ...fixture,
    order: {
      ...fixture.order,
      status: "OPEN",
    },
  })
  const unfilled = await handleTerminalPartialBuy({
    ...fixture,
    order: {
      ...fixture.order,
      executedQuantity: { amount: "0" },
    },
  })
  assert.equal(nonTerminal, null, "An open BUY must remain on the ordinary fill path")
  assert.equal(unfilled, null, "A terminal BUY without executed inventory must not latch STOP")
  assert.equal(fixture.calls.length, 0, "Ineligible BUY states must not trigger STOP or SELL replanning")
})

test("defers terminal partial BUY reconciliation during recovery", async () => {
  const fixture = createFixture({
    recoveryMode: true,
  })
  const result = await handleTerminalPartialBuy({
    ...fixture,
    symbol: "ADAUSDT",
  })
  assert.equal(result.data.recoveryReplacementDeferred, true, "Recovery mode must defer terminal partial BUY reconciliation")
  assert.equal(fixture.state.deferredEvaluations.has("ADAUSDT"), true, "Deferred recovery state must be retained by the LPR state")
  assert.equal(fixture.calls.length, 0, "Recovery deferral must not latch a new STOP or replan SELL")
})

test("durably latches STOP before replanning a terminal partial BUY", async () => {
  const fixture = createFixture()
  const result = await handleTerminalPartialBuy({
    ...fixture,
    symbol: "ADAUSDT",
  })
  assert.equal(result.data.recoverySellRecalculationScheduled, true, "SELL replanning must run after durable STOP acknowledgement")
  assert.deepEqual(
    fixture.calls.map(({ stage }) => stage),
    ["stop", "replan"],
    "Durable STOP must precede the terminal BUY fill reconciliation",
  )
  assert.equal(
    fixture.calls[1].input.allowTerminalPartialFill,
    true,
    "Only the durable-STOP path may opt into terminal partial BUY accounting",
  )
})

test("fails closed when durable STOP is unavailable or unacknowledged", async () => {
  const unavailable = createFixture({
    withStop: false,
  })
  const unavailableResult = await handleTerminalPartialBuy({
    ...unavailable,
    symbol: "ADAUSDT",
  })
  assert.equal(unavailableResult.ok, false, "Missing durable STOP capability must fail closed")
  assert.equal(unavailable.calls.length, 0, "SELL replanning must not run without a STOP capability")
  const unacknowledged = createFixture({
    stopResult: {
      ok: false,
      errors: [new Error("not durable")],
    },
  })
  const unacknowledgedResult = await handleTerminalPartialBuy({
    ...unacknowledged,
    symbol: "ADAUSDT",
  })
  assert.equal(unacknowledgedResult.ok, false, "Unacknowledged STOP must fail closed")
  assert.equal(unacknowledged.calls.length, 1, "SELL replanning must not run after an unacknowledged STOP")
})
