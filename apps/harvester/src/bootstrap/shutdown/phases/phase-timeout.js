import {
  ShutdownPhaseStillRunningError,
  ShutdownPhaseTimeoutError,
} from "../diagnostics/shutdown-errors.js"

function createPhaseTimeoutError({ phase, timeoutMs, elapsedMs } = {}) {
  return new ShutdownPhaseTimeoutError({
    phase,
    timeoutMs,
    elapsedMs,
  })
}
function createPendingPhaseError({ phase, pending, now } = {}) {
  return new ShutdownPhaseStillRunningError({
    phase,
    timeoutMs: pending.timeoutMs,
    elapsedMs: Math.max(0, now() - pending.startedAt),
  })
}
function createPhaseTimeout({ phase, timeoutMs, startedAt, controller, now, setTimeoutFn } = {}) {
  if (timeoutMs === null) {
    return {
      promise: null,
      timeoutHandle: undefined,
      getError: () => undefined,
    }
  }
  let timeoutHandle
  let timeoutError
  const promise = new Promise((resolve) => {
    timeoutHandle = setTimeoutFn({
      phase,
      timeoutMs,
      callback: () => {
        const error = createPhaseTimeoutError({
          phase,
          timeoutMs,
          elapsedMs: Math.max(0, now() - startedAt),
        })
        timeoutError = error
        controller.abort(error)
        resolve({
          status: "timed_out",
          error,
        })
      },
    })
  })
  return {
    promise,
    timeoutHandle,
    getError: () => timeoutError,
  }
}
function getPhaseErrorStatus(error) {
  if (error?.code === "SHUTDOWN_PHASE_TIMEOUT") {
    return "TIMED_OUT"
  }
  if (error?.code === "SHUTDOWN_PHASE_STILL_RUNNING") {
    return "PENDING"
  }
  return "FAILED"
}

export {
  createPendingPhaseError,
  createPhaseTimeout,
  createPhaseTimeoutError,
  getPhaseErrorStatus,
}
