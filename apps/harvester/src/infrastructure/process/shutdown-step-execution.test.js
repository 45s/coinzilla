import assert from "node:assert/strict"
import test from "node:test"

import {
  assertShutdownTimeout,
  createShutdownProcessHold,
  createShutdownTimeoutError,
} from "./shutdown-step-execution.js"

test("shutdown process hold remains active until released and releases idempotently", () => {
  let callback
  let cleared = 0
  const release = createShutdownProcessHold({
    setIntervalFn: ({ callback: intervalCallback, intervalMs }) => {
      callback = intervalCallback
      assert.equal(intervalMs, 60_000)
      return "hold-1"
    },
    clearIntervalFn: (handle) => {
      assert.equal(handle, "hold-1")
      cleared += 1
    },
  })

  assert.equal(typeof callback, "function")
  release()
  release()
  assert.equal(cleared, 1)
})

test("shutdown timeout errors preserve phase and timeout evidence", () => {
  const error = createShutdownTimeoutError({
    phase: "OBSERVABILITY_CLEANUP",
    timeoutMs: 5_000,
  })

  assert.equal(error.code, "HARVESTER_SHUTDOWN_STEP_TIMEOUT")
  assert.equal(error.phase, "OBSERVABILITY_CLEANUP")
  assert.equal(error.timeoutMs, 5_000)
  assert.throws(
    () => assertShutdownTimeout({
      phase: "OBSERVABILITY_CLEANUP",
      timeoutMs: 0,
    }),
    TypeError,
  )
})
