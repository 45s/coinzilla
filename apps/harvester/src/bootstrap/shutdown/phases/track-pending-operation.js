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
function trackPendingPhaseOperation({ pendingPhaseOperations, phase, operationPromise, startedAt, timeoutMs } = {}) {
  pendingPhaseOperations.set(phase, {
    operationPromise,
    startedAt,
    timeoutMs,
  })
  operationPromise.then(() => {
    if (pendingPhaseOperations.get(phase)?.operationPromise === operationPromise) {
      pendingPhaseOperations.delete(phase)
    }
  })
}

export {
  getPendingPhaseOperationsSnapshot,
  trackPendingPhaseOperation,
}
