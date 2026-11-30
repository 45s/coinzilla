import assert from "node:assert/strict"
import test from "node:test"

import {
  ShutdownPhaseStillRunningError,
  ShutdownPhaseTimeoutError,
} from "../diagnostics/shutdown-errors.js"
import {
  ShutdownPhaseStillRunningError as CompatibilityStillRunningError,
  ShutdownPhaseTimeoutError as CompatibilityTimeoutError,
} from "../shutdown-phase-errors.js"

test("keeps the legacy shutdown error entry point compatible", () => {
  assert.equal(CompatibilityStillRunningError, ShutdownPhaseStillRunningError, "The compatibility pending error export must retain its identity.")
  assert.equal(CompatibilityTimeoutError, ShutdownPhaseTimeoutError, "The compatibility timeout error export must retain its identity.")
})

test("describes a timed-out phase with stable code and safe scalar context", () => {
  const error = new ShutdownPhaseTimeoutError({
    phase: "JOURNAL_FLUSH",
    timeoutMs: 30_000,
    elapsedMs: 30_001,
  })

  assert.equal(error.code, "SHUTDOWN_PHASE_TIMEOUT", "Timeouts must use a stable shutdown-owned error code.")
  assert.equal(error.phase, "JOURNAL_FLUSH", "The timeout must identify the failed phase.")
  assert.equal(error.status, "TIMED_OUT", "The timeout must distinguish an expired deadline from an ordinary failure.")
  assert.equal(error.pendingOperation, true, "A timed-out phase must disclose that its operation may still be running.")
  assert.deepEqual(error.context, {
    phase: "JOURNAL_FLUSH",
    status: "TIMED_OUT",
    timeoutMs: 30_000,
    elapsedMs: 30_001,
  }, "The structured context must preserve the bounded phase timing facts.")
})

test("describes an overlapping phase attempt as still pending", () => {
  const error = new ShutdownPhaseStillRunningError({
    phase: "BROKER_DISCONNECT",
    timeoutMs: 30_000,
    elapsedMs: 12_500,
  })

  assert.equal(error.code, "SHUTDOWN_PHASE_STILL_RUNNING", "An overlapping attempt must have its own stable error code.")
  assert.equal(error.phase, "BROKER_DISCONNECT", "The pending error must identify the phase already running.")
  assert.equal(error.status, "PENDING", "A pending operation must not be misreported as timed out or failed.")
  assert.equal(error.elapsedMs, 12_500, "The pending error must report elapsed time for the original operation.")
})
