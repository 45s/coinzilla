import assert from "node:assert/strict"
import nodeTest from "node:test"
import { createPauseHandler } from "./create-strategy-safety-pause-workflow.js"

function createPauseState() {
  return {
    paused: new Set(),
    durablePausedMarkets: new Set(),
    strategySafetyPauseStatuses: new Map(),
    strategySafetyPauseCancellationInProgress: new Set(),
    registry: {
      getActiveOrders: () => [],
      getOwnership: () => undefined,
    },
  }
}

function createPauseWorkflow({ state, factResult }) {
  return createPauseHandler({
    state,
    onOperationalStateStrategyMarketPaused: async () => factResult,
    publishStrategyPaused: async () => ({ ok: true }),
    eventPublisher: {
      publish: () => ({ ok: true }),
    },
    onSafetyBlockerRaised: async () => ({
      ok: true,
      data: {
        durable: true,
        record: {
          data: {
            blockerId: "strategy-safety-pause-test",
          },
        },
      },
    }),
    cancelOwnedBuyOrdersWithinTransition: async () => ({
      ok: true,
      data: {
        canceled: 0,
        reconciled: 0,
      },
    }),
  })
}

nodeTest("strategy safety pause persists the pause before returning a completed status", async () => {
  const state = createPauseState()
  const pause = createPauseWorkflow({
    state,
    factResult: {
      ok: true,
      data: {
        durable: true,
      },
    },
  })

  const result = await pause({
    symbol: "ADAUSDT",
    reason: "STRATEGY_ORDER_VALIDATION_FAILED",
  })

  assert.equal(result.ok, true)
  assert.equal(result.data.status, "NOT_REQUIRED")
  assert.equal(state.paused.has("ADAUSDT"), true)
  assert.equal(state.durablePausedMarkets.has("ADAUSDT"), true)
  assert.equal(state.strategySafetyPauseCancellationInProgress.has("ADAUSDT"), false)
})

nodeTest("strategy safety pause fails closed when its durable pause fact is not committed", async () => {
  const state = createPauseState()
  const pause = createPauseWorkflow({
    state,
    factResult: {
      ok: false,
      errors: [new Error("durable pause append failed")],
    },
  })

  const result = await pause({
    symbol: "ADAUSDT",
    reason: "STRATEGY_ORDER_VALIDATION_FAILED",
  })

  assert.equal(result.ok, false)
  assert.equal(result.errors[0].code, "STRATEGY_SAFETY_PAUSE_INCOMPLETE")
  assert.equal(state.paused.has("ADAUSDT"), true)
  assert.equal(state.durablePausedMarkets.has("ADAUSDT"), true)
  assert.equal(state.strategySafetyPauseCancellationInProgress.has("ADAUSDT"), false)
})
