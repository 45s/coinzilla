import assert from "node:assert/strict"
import test from "node:test"

import {
  createPendingPhaseError,
  createPhaseTimeout,
  getPhaseErrorStatus,
} from "./phase-timeout.js"

test("aborts the bounded operation and exposes a typed timeout result", async () => {
  const controller = new AbortController()
  let timeoutCallback
  const timeout = createPhaseTimeout({
    phase: "JOURNAL_FLUSH",
    timeoutMs: 50,
    startedAt: 10,
    controller,
    now: () => 61,
    setTimeoutFn: ({ callback }) => {
      timeoutCallback = callback
      return 9
    },
  })

  assert.equal(typeof timeoutCallback, "function", "A bounded phase must register its deadline callback.")
  timeoutCallback()
  const outcome = await timeout.promise

  assert.equal(controller.signal.aborted, true, "The timeout must signal cancellation to the underlying operation.")
  assert.equal(outcome.status, "timed_out", "The deadline must produce an explicit timed-out outcome.")
  assert.equal(outcome.error.code, "SHUTDOWN_PHASE_TIMEOUT", "The timeout must use its stable error code.")
  assert.equal(outcome.error.elapsedMs, 51, "The timeout must retain the measured elapsed duration.")
  assert.equal(getPhaseErrorStatus(outcome.error), "TIMED_OUT", "Timeout status must remain distinct from ordinary failure.")
})

test("does not create a timer for an explicitly unbounded safety proof", () => {
  const controller = new AbortController()
  const timeout = createPhaseTimeout({
    phase: "STRATEGY_SHUTDOWN_SAFETY",
    timeoutMs: null,
    startedAt: 10,
    controller,
    now: () => 10,
    setTimeoutFn: () => {
      throw new Error("An unbounded strategy proof must not schedule a timeout.")
    },
  })

  assert.equal(timeout.promise, null, "An explicitly unbounded proof must not race an artificial deadline.")
  assert.equal(timeout.timeoutHandle, undefined, "An unbounded proof must not retain a timer handle.")
  assert.equal(timeout.getError(), undefined, "An unbounded proof must not manufacture a timeout error.")
})

test("identifies a still-running retry with its original phase and elapsed time", () => {
  const pending = {
    startedAt: 10,
    timeoutMs: 50,
  }
  const error = createPendingPhaseError({
    phase: "BROKER_DISCONNECT",
    pending,
    now: () => 35,
  })

  assert.equal(error.code, "SHUTDOWN_PHASE_STILL_RUNNING", "An overlapping attempt must use its own stable code.")
  assert.equal(error.phase, "BROKER_DISCONNECT", "The pending error must identify the original operation.")
  assert.equal(error.status, "PENDING", "An unresolved operation must remain explicitly pending.")
  assert.equal(error.elapsedMs, 25, "The pending error must measure time since the original attempt.")
  assert.equal(getPhaseErrorStatus(error), "PENDING", "Pending must not be collapsed into timeout or failure.")
})
