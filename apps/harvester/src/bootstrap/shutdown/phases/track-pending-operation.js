function getPendingPhaseOperationsSnapshot({ pendingPhaseOperations, now } = {}) {
  return Object.freeze(
    [...pendingPhaseOperations.entries()].map(([phase, pending]) => Object.freeze({
      phase,
      status: "PENDING",
      pendingOperation: true,
      startedAt: pending.startedAt,
      timeoutMs: pending.timeoutMs,
      elapsedMs: Math.max(0, now() - pending.startedAt),
    })),
  )
}
function trackPendingPhaseOperation({
  pendingPhaseOperations,
  phase,
  operationPromise,
  startedAt,
  timeoutMs,
  now,
  onSettled,
} = {}) {
  const pendingOperation = {
    operationPromise,
    startedAt,
    timeoutMs,
    timedOut: false,
  }
  pendingPhaseOperations.set(phase, pendingOperation)
  operationPromise.then((outcome) => {
    if (pendingPhaseOperations.get(phase)?.operationPromise !== operationPromise) {
      return
    }
    pendingPhaseOperations.delete(phase)
    if (pendingOperation.timedOut) {
      onSettled?.({
        phase,
        startedAt,
        endedAt: now(),
        timeoutMs,
        outcome,
      })
    }
  })
  return pendingOperation
}

export {
  getPendingPhaseOperationsSnapshot,
  trackPendingPhaseOperation,
}
