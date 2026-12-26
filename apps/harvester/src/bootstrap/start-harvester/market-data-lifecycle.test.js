import assert from "node:assert/strict"
import nodeTest from "node:test"
import {
  createHarvesterMarketDataLifecycleStarter,
  createHarvesterMarketDataLifecycleStopper,
  unsubscribeMarketDataEntries,
} from "./market-data-lifecycle.js"

nodeTest("starts market-data services once when start is requested repeatedly", async () => {
  const state = {
    started: false,
    stopped: false,
    startPromise: undefined,
  }
  let startCalls = 0
  const start = createHarvesterMarketDataLifecycleStarter({
    state,
    startServices: async () => {
      startCalls += 1
    },
  })
  const first = await start()
  const second = await start()
  assert.equal(first.started, true)
  assert.equal(second.started, true)
  assert.equal(startCalls, 1, "Repeated start calls must share the single start lifecycle.")
})

nodeTest("waits for pending start before unsubscribing and confirms stop only after all subscriptions close", async () => {
  const calls = []
  let releaseStart
  const startPromise = new Promise((resolve) => {
    releaseStart = resolve
  })
  const state = {
    stopped: false,
    startPromise,
    stopPromise: undefined,
  }
  const resources = {
    userDataState: {
      marketIntakeStopped: false,
    },
    bookSubscriptions: [{
      unsubscribe: async () => calls.push("book"),
    }],
    subscriptions: [{
      unsubscribe: async () => calls.push("market"),
    }],
  }
  const stop = createHarvesterMarketDataLifecycleStopper({
    state,
    resources,
  })
  const stopping = stop()
  await Promise.resolve()
  assert.deepEqual(calls, [], "Subscriptions must remain until pending start settles.")
  releaseStart()
  const result = await stopping
  assert.equal(result.ok, true)
  assert.equal(state.stopped, true, "The lifecycle is stopped only after every unsubscribe succeeds.")
  assert.equal(resources.userDataState.marketIntakeStopped, true)
  assert.deepEqual(calls, ["book", "market"], "Book subscriptions are closed before market subscriptions.")
})

nodeTest("retains failed subscription entries so shutdown can retry their unsubscribe", async () => {
  const calls = []
  const entries = [
    {
      unsubscribe: async () => calls.push("first"),
    },
    {
      unsubscribe: async () => {
        calls.push("second")
        throw new Error("unsubscribe failed")
      },
    },
  ]
  const errors = await unsubscribeMarketDataEntries(entries)
  assert.equal(errors.length, 1, "An unsubscribe failure must remain visible.")
  assert.deepEqual(calls, ["second", "first"], "Subscriptions must be closed in reverse acquisition order.")
  assert.equal(entries.length, 1, "A failed subscription must remain registered for retry.")
  assert.equal(entries[0].unsubscribe instanceof Function, true)
})
