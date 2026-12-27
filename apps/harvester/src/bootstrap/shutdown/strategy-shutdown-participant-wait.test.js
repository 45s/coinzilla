import assert from "node:assert/strict"
import test from "node:test"

import { waitForParticipantWithDeadline } from "./strategy-shutdown-participant-wait.js"

function createOptions(overrides = {}) {
  return {
    participant: {
      strategyId: "legacy-position-reducer",
      waitUntilSafe: async () => ({ ok: true }),
      isSafeToShutdown: () => true,
    },
    timeoutMs: 100,
    setTimeoutFn: () => 1,
    clearTimeoutFn: () => {},
    activeParticipantWaits: new Map(),
    now: () => 100,
    ...overrides,
  }
}

test("confirms participant shutdown safety", async () => {
  const result = await waitForParticipantWithDeadline(createOptions())
  assert.deepEqual(result, { ok: true })
})

test("fails closed when a participant does not prove safety", async () => {
  await assert.rejects(
    waitForParticipantWithDeadline(createOptions({
      participant: {
        strategyId: "legacy-position-reducer",
        waitUntilSafe: async () => ({
          ok: false,
          errors: [new Error("open order remains")],
        }),
        isSafeToShutdown: () => false,
      },
    })),
    (error) => error.code === "STRATEGY_SHUTDOWN_SAFETY_UNPROVEN" &&
      error.status === "BLOCKED" &&
      error.message === "open order remains",
  )
})

test("aborts before starting a participant safety operation", async () => {
  const controller = new AbortController()
  const reason = new Error("shutdown cancelled")
  controller.abort(reason)
  let started = false
  await assert.rejects(
    waitForParticipantWithDeadline(createOptions({
      signal: controller.signal,
      participant: {
        strategyId: "legacy-position-reducer",
        waitUntilSafe: async () => {
          started = true
          return { ok: true }
        },
        isSafeToShutdown: () => true,
      },
    })),
    (error) => error === reason,
  )
  assert.equal(started, false)
})

test("times out an unconfirmed participant and retains its pending operation", async () => {
  const activeParticipantWaits = new Map()
  let triggerTimeout
  const result = waitForParticipantWithDeadline(createOptions({
    activeParticipantWaits,
    timeoutMs: 1,
    setTimeoutFn: (callback) => {
      triggerTimeout = callback
      return 1
    },
    participant: {
      strategyId: "legacy-position-reducer",
      waitUntilSafe: () => new Promise(() => {}),
      isSafeToShutdown: () => false,
    },
  }))
  triggerTimeout()
  await assert.rejects(
    result,
    (error) => error.code === "STRATEGY_SHUTDOWN_PARTICIPANT_TIMED_OUT" &&
      error.status === "TIMED_OUT",
  )
  assert.equal(activeParticipantWaits.get("legacy-position-reducer").timedOut, true)
})
