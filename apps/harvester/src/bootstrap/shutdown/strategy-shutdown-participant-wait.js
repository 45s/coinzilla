import { logStrategyShutdownDiagnostic } from "./strategy-shutdown-diagnostics.js"
import {
  createParticipantTimeoutError,
  createPendingParticipantWaitError,
  createParticipantResultError,
  getParticipantSnapshot,
} from "./strategy-shutdown-participant-errors.js"

function createParticipantWaitPromise({
  participant,
  participantController,
  activeParticipantWaits,
  timeoutMs,
  now,
} = {}) {
  const { strategyId } = participant
  const pending = activeParticipantWaits.get(strategyId)
  if (pending) {
    throw createPendingParticipantWaitError({
      participant,
      pending,
      now,
    })
  }
  const startedAt = now()
  const pendingOperation = {
    operationPromise: null,
    startedAt,
    timeoutMs,
  }
  activeParticipantWaits.set(strategyId, pendingOperation)
  let operation
  try {
    operation = participant.waitUntilSafe({
      signal: participantController.signal,
      timeoutMs,
      now,
    })
  } catch (reason) {
    operation = Promise.reject(reason)
  }
  const operationPromise = Promise.resolve(operation).then(
    (value) => {
      if (activeParticipantWaits.get(strategyId) === pendingOperation) {
        activeParticipantWaits.delete(strategyId)
      }
      return {
        status: "fulfilled",
        value,
      }
    },
    (reason) => {
      if (activeParticipantWaits.get(strategyId) === pendingOperation) {
        activeParticipantWaits.delete(strategyId)
      }
      return {
        status: "rejected",
        reason,
      }
    },
  )
  pendingOperation.operationPromise = operationPromise
  return operationPromise
}

function createParticipantTimeoutPromise({
  participant,
  participantController,
  timeoutMs,
  setTimeoutFn,
  now,
  startedAt,
  timeoutState,
  activeParticipantWaits,
} = {}) {
  let timeoutHandle
  const promise = new Promise((resolve) => {
    timeoutHandle = setTimeoutFn(() => {
      const pending = activeParticipantWaits.get(participant.strategyId)
      if (pending) {
        pending.timedOut = true
      }
      const reason = createParticipantTimeoutError({
        participant,
        timeoutMs,
        now,
        startedAt,
      })
      timeoutState.error = reason
      participantController.abort(reason)
      resolve({
        status: "timed_out",
        reason,
      })
    }, timeoutMs)
  })
  return {
    promise,
    timeoutHandle,
  }
}

function createParticipantAbortPromise({ signal,
  participantController,
  abortState } = {}) {
  let removeAbortListener = () => {}
  const promise = new Promise((resolve) => {
    const onAbort = () => {
      const reason = signal?.reason ?? new Error("Strategy shutdown safety was aborted")
      abortState.reason = reason
      participantController.abort(reason)
      resolve({
        status: "aborted",
        reason,
      })
    }
    if (signal?.aborted) {
      onAbort()
      return
    }
    signal?.addEventListener("abort",
      onAbort, { once: true })
    removeAbortListener = () => signal?.removeEventListener("abort", onAbort)
  })
  return {
    promise,
    removeAbortListener,
  }
}

function resolveParticipantWaitOutcome({ outcome,
  timeoutState,
  abortState,
  participant } = {}) {
  if (timeoutState.error) {
    throw timeoutState.error
  }
  if (abortState.reason) {
    throw abortState.reason
  }
  if (outcome.status !== "fulfilled") {
    throw outcome.reason
  }
  if (outcome.value?.ok !== true) {
    throw createParticipantResultError({
      participant,
      result: outcome.value,
    })
  }
  return outcome.value
}

function isParticipantSafeToShutdown(participant) {
  try {
    return participant.isSafeToShutdown() === true
  } catch (error) {
    error.code ??= "STRATEGY_SHUTDOWN_SAFETY_CHECK_FAILED"
    error.status ??= "FAILED"
    error.operation ??= "isSafeToShutdown"
    throw error
  }
}

async function waitForParticipantSafetyProof({
  participant,
  participantController,
  activeParticipantWaits,
  timeoutMs,
  now,
  startedAt,
  timeoutPromise,
  abortPromise,
  timeoutState,
  abortState,
} = {}) {
  const deadlineAt = startedAt + timeoutMs
  while (true) {
    const remainingTimeoutMs = Math.max(1, deadlineAt - now())
    const participantPromise = createParticipantWaitPromise({
      participant,
      participantController,
      activeParticipantWaits,
      timeoutMs: remainingTimeoutMs,
      now,
    })
    const outcome = await Promise.race([
      participantPromise,
      timeoutPromise,
      abortPromise,
    ])
    const result = resolveParticipantWaitOutcome({
      outcome,
      timeoutState,
      abortState,
      participant,
    })
    if (isParticipantSafeToShutdown(participant)) {
      return result
    }
  }
}

function logParticipantWaitFailure({ participant, error, startedAt, timeoutMs, now, logger, shutdownCorrelationId, activeParticipantWaits } = {}) {
  const timedOut = error?.status === "TIMED_OUT" ||
    error?.code === "STRATEGY_SHUTDOWN_PARTICIPANT_TIMED_OUT"
  logStrategyShutdownDiagnostic({
    logger,
    shutdownCorrelationId,
    diagnosticEvent: timedOut ? "PARTICIPANT_WAIT_TIMED_OUT" : "PARTICIPANT_WAIT_FAILED",
    participant,
    status: error?.status ?? "FAILED",
    startedAt,
    timeoutMs,
    now,
    error,
    safetySnapshot: getParticipantSnapshot(participant),
  })
  const pending = activeParticipantWaits.get(participant.strategyId)
  if (!pending?.operationPromise) {
    return
  }
  pending.operationPromise.then((outcome) => logStrategyShutdownDiagnostic({
    logger,
    shutdownCorrelationId,
    diagnosticEvent: "PARTICIPANT_PENDING_OPERATION_SETTLED",
    participant,
    status: outcome.status === "fulfilled" ? "SETTLED" : "REJECTED",
    startedAt: pending.startedAt,
    timeoutMs: pending.timeoutMs,
    now,
    error: outcome.status === "rejected" ? outcome.reason : undefined,
    safetySnapshot: getParticipantSnapshot(participant),
  }))
}

async function awaitParticipantSafetyProof(options = {}) {
  const result = await waitForParticipantSafetyProof({
    participant: options.participant,
    participantController: options.participantController,
    activeParticipantWaits: options.activeParticipantWaits,
    timeoutMs: options.timeoutMs,
    now: options.now,
    startedAt: options.startedAt,
    timeoutPromise: options.timeoutPromise,
    abortPromise: options.abortPromise,
    timeoutState: options.timeoutState,
    abortState: options.abortState,
  })
  logStrategyShutdownDiagnostic({
    logger: options.logger,
    shutdownCorrelationId: options.shutdownCorrelationId,
    diagnosticEvent: "PARTICIPANT_WAIT_COMPLETED",
    participant: options.participant,
    status: "SAFE",
    startedAt: options.startedAt,
    timeoutMs: options.timeoutMs,
    now: options.now,
    safetySnapshot: getParticipantSnapshot(options.participant),
  })
  return result
}

function createParticipantWaitSignals({ participant, signal, timeoutMs, setTimeoutFn, now, startedAt, activeParticipantWaits } = {}) {
  const participantController = new AbortController()
  const timeoutState = { error: null }
  const abortState = { reason: null }
  const timeout = createParticipantTimeoutPromise({
    participant,
    participantController,
    timeoutMs,
    setTimeoutFn,
    now,
    startedAt,
    timeoutState,
    activeParticipantWaits,
  })
  const abort = createParticipantAbortPromise({
    signal,
    participantController,
    abortState,
  })
  return {
    participantController,
    timeoutState,
    abortState,
    timeout,
    abort,
  }
}

async function executeParticipantWaitWithCleanup({ options, startedAt, signals } = {}) {
  const {
    participant,
    timeoutMs,
    now,
    logger,
    shutdownCorrelationId,
    activeParticipantWaits,
    clearTimeoutFn,
  } = options
  try {
    return await awaitParticipantSafetyProof({
      participant,
      participantController: signals.participantController,
      activeParticipantWaits,
      timeoutMs,
      now,
      timeoutPromise: signals.timeout.promise,
      abortPromise: signals.abort.promise,
      timeoutState: signals.timeoutState,
      abortState: signals.abortState,
      startedAt,
      logger,
      shutdownCorrelationId,
    })
  } catch (error) {
    logParticipantWaitFailure({
      participant,
      error,
      startedAt,
      timeoutMs,
      now,
      logger,
      shutdownCorrelationId,
      activeParticipantWaits,
    })
    throw error
  } finally {
    if (signals.timeout.timeoutHandle !== undefined) {
      clearTimeoutFn(signals.timeout.timeoutHandle)
    }
    signals.abort.removeAbortListener()
  }
}

function logParticipantWaitStarted({ participant, startedAt, timeoutMs, now, logger, shutdownCorrelationId } = {}) {
  logStrategyShutdownDiagnostic({
    logger,
    shutdownCorrelationId,
    diagnosticEvent: "PARTICIPANT_WAIT_STARTED",
    participant,
    status: "STARTED",
    startedAt,
    timeoutMs,
    now,
  })
}

// Keep the deadline, cancellation, and pending-operation cleanup in one auditable boundary.
export async function waitForParticipantWithDeadline(options = {}) {
  const {
    participant,
    signal,
    timeoutMs,
    setTimeoutFn,
    clearTimeoutFn,
    activeParticipantWaits,
    now,
  } = options
  const startedAt = now()
  logParticipantWaitStarted({
    ...options,
    startedAt,
  })
  let signals
  try {
    if (signal?.aborted) {
      throw signal.reason ?? new Error("Strategy shutdown safety was aborted")
    }
    const pending = activeParticipantWaits.get(participant.strategyId)
    if (pending) {
      throw createPendingParticipantWaitError({
        participant,
        pending,
        now,
      })
    }
    signals = createParticipantWaitSignals({
      participant,
      signal,
      timeoutMs,
      setTimeoutFn,
      now,
      startedAt,
      activeParticipantWaits,
    })
    return await executeParticipantWaitWithCleanup({
      options: {
        ...options,
        clearTimeoutFn,
      },
      startedAt,
      signals,
    })
  } catch (error) {
    if (!signals) {
      logParticipantWaitFailure({
        ...options,
        error,
        startedAt,
      })
    }
    throw error
  }
}
