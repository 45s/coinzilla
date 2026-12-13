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

function createGatedPauseEventPublisher(events) {
  let releasePublication
  let resolvePublicationStarted
  const publicationGate = new Promise((resolve) => {
    releasePublication = resolve
  })
  const publicationStarted = new Promise((resolve) => {
    resolvePublicationStarted = resolve
  })
  return {
    publicationStarted,
    releasePublication: () => releasePublication(),
    eventPublisher: gatedPublisher.eventPublisher,
  }
}

nodeTest("awaits the canonical pause event acknowledgement before canceling owned BUYs", async () => {
  const state = createPauseState()
  const events = []
  let resolveCancellationStarted
  const cancellationStartedSignal = new Promise((resolve) => {
    resolveCancellationStarted = resolve
  })
  let cancellationStarted = false
  const gatedPublisher = createGatedPauseEventPublisher(events)
  const pause = createPauseHandler({
    state,
    onOperationalStateStrategyMarketPaused: async () => ({
      ok: true,
      data: { durable: true },
    }),
    eventPublisher: {
      publish: async (event) => {
        events.push(event)
        if (event.name === "strategy.paused") {
          resolvePublicationStarted()
          await publicationGate
        }
        return { ok: true }
      },
    },
    cancelOwnedBuyOrdersWithinTransition: async () => {
      cancellationStarted = true
      resolveCancellationStarted()
      return {
        ok: true,
        data: {
          canceled: 0,
          reconciled: 0,
        },
      }
    },
  })

  const pendingPause = pause({
    symbol: "ADAUSDT",
    reason: "STRATEGY_EVALUATION_FAILED",
    error: new Error("forced strategy evaluation failure"),
  })
  const firstAction = await Promise.race([
    gatedPublisher.publicationStarted.then(() => "pause-published"),
    cancellationStartedSignal.then(() => "cancellation-started"),
  ])
  assert.equal(firstAction, "pause-published", "The canonical pause event must be submitted before cancellation.")
  assert.equal(events.length, 1, "The canonical pause event must be submitted before cancellation.")
  assert.equal(events[0].name, "strategy.paused", "The event must use the canonical strategy-paused name.")
  assert.equal(cancellationStarted, false, "Owned BUY cancellation must wait for EventBus acknowledgement.")

  gatedPublisher.releasePublication()
  const result = await pendingPause
  assert.equal(result.ok, true, "The pause completes after durable fact and EventBus publication succeed.")
  assert.equal(cancellationStarted, true, "Owned BUY cancellation may start after pause publication is acknowledged.")
  assert.deepEqual([...state.paused], ["ADAUSDT"], "The strategy pause remains latched throughout cancellation.")
  assert.deepEqual([...state.durablePausedMarkets], ["ADAUSDT"], "The durable pause marker remains latched.")
})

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
