import { createPhaseLogger } from "../diagnostics/shutdown-phase-logger.js"
import { getPendingPhaseOperationsSnapshot } from "./track-pending-operation.js"
import { createRunPhase, isPhaseFailureResult } from "./execute-phase.js"

export const DEFAULT_SHUTDOWN_PHASE_TIMEOUT_MS = 30_000

export function createPhaseRunner({
  logger,
  now,
  shutdownRequestedAt,
  shutdownCorrelationId,
  phaseTimeoutMs = DEFAULT_SHUTDOWN_PHASE_TIMEOUT_MS,
  setTimeoutFn = ({ callback, timeoutMs }) => setTimeout(callback, timeoutMs),
  clearTimeoutFn = (handle) => clearTimeout(handle),
  pendingPhaseOperations = new Map(),
} = {}) {
  const logPhase = createPhaseLogger({
    logger,
    now,
    shutdownRequestedAt,
    shutdownCorrelationId,
  })
  const runPhase = createRunPhase({
    pendingPhaseOperations,
    phaseTimeoutMs,
    now,
    setTimeoutFn,
    clearTimeoutFn,
    logPhase,
  })
  return {
    logPhase,
    isPhaseFailure: isPhaseFailureResult,
    runPhase,
    getPendingOperationsSnapshot: () => getPendingPhaseOperationsSnapshot({
      pendingPhaseOperations,
      now,
    }),
  }
}
