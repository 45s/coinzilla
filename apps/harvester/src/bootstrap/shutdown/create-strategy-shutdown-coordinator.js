export const DEFAULT_STRATEGY_SHUTDOWN_TIMEOUT_MS = 600_000

import {
  createBeginShutdownOperation,
  getParticipantSnapshot,
  getPendingParticipantWait,
  waitForStrategyShutdownParticipants,
} from "./strategy-shutdown-participants.js"

function validateStrategyShutdownCoordinator({ participants,
  timeoutMs } = {}) {
  if (!Array.isArray(participants)) {
    throw new TypeError("Strategy shutdown participants must be an array")
  }
  const hasInvalidParticipant = participants.some((participant) =>
    !participant ||
    typeof participant.strategyId !== "string" ||
    participant.strategyId.trim().length === 0 ||
    typeof participant.beginShutdown !== "function" ||
    typeof participant.waitUntilSafe !== "function" ||
    typeof participant.isSafeToShutdown !== "function")
  if (hasInvalidParticipant) {
    throw new TypeError("Every strategy shutdown participant must expose identity and lifecycle operations")
  }
  const strategyIds = participants.map((participant) => participant.strategyId)
  if (new Set(strategyIds).size !== strategyIds.length) {
    throw new TypeError("Strategy shutdown participant strategyId values must be unique")
  }
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) {
    throw new TypeError("Strategy shutdown timeoutMs must be a positive safe integer")
  }
}

function createBeginShutdownHandler({ participants,
  state,
  now } = {}) {
  return () => {
    if (state.beginPromise) {
      return state.beginPromise
    }
    state.shutdownRequestedAt = now()
    const operation = createBeginShutdownOperation({
      participants,
      activeParticipantWaits: state.activeParticipantWaits,
      shutdownRequestedAt: state.shutdownRequestedAt,
      now,
    })
    state.beginPromise = operation.promise
    state.beginCompleted = operation.completed
    state.beginError = operation.error ?? null
    const { beginPromise } = state
    beginPromise.then(
      () => {
        if (state.beginPromise === beginPromise) {
          state.beginCompleted = true
        }
      },
      () => {
        if (state.beginPromise === beginPromise) {
          state.beginPromise = null
          state.beginCompleted = false
          state.beginError = null
        }
      },
    )
    state.beginPromise.catch(() => {})
    return state.beginPromise
  }
}

function resolveParticipantWaitTimeout({ configuredTimeoutMs,
  requestedTimeoutMs } = {}) {
  if (requestedTimeoutMs === undefined) {
    return configuredTimeoutMs
  }
  if (!Number.isSafeInteger(requestedTimeoutMs) || requestedTimeoutMs <= 0) {
    throw new TypeError("Strategy shutdown wait timeoutMs must be a positive safe integer")
  }
  return Math.min(configuredTimeoutMs, requestedTimeoutMs)
}

function createWaitUntilSafeHandler({ participants,
  state,
  timeoutMs,
  setTimeoutFn,
  clearTimeoutFn,
  now,
  beginShutdown,
  logger,
  shutdownCorrelationId } = {}) {
  return async ({ signal,
    timeoutMs: requestedTimeoutMs } = {}) => {
    const effectiveTimeoutMs = resolveParticipantWaitTimeout({
      configuredTimeoutMs: timeoutMs,
      requestedTimeoutMs,
    })
    const pendingBegin = beginShutdown()
    if (!state.beginCompleted) {
      await pendingBegin
    }
    if (state.beginError) {
      throw state.beginError
    }
    return waitForStrategyShutdownParticipants({
      participants,
      signal,
      timeoutMs: effectiveTimeoutMs,
      setTimeoutFn,
      clearTimeoutFn,
      activeParticipantWaits: state.activeParticipantWaits,
      shutdownRequestedAt: state.shutdownRequestedAt,
      now,
      logger,
      shutdownCorrelationId,
    })
  }
}

function createSafetyPredicate({ participants,
  state } = {}) {
  return () => state.activeParticipantWaits.size === 0 && participants.every((participant) => {
    try {
      return participant.isSafeToShutdown() === true
    } catch {
      return false
    }
  })
}

function createSafetySnapshotGetter({ participants,
  state,
  now } = {}) {
  return () => Object.freeze(participants.map((participant) => {
    const snapshot = getParticipantSnapshot(participant)
    const pending = getPendingParticipantWait({
      activeParticipantWaits: state.activeParticipantWaits,
      strategyId: participant.strategyId,
      now,
    })
    if (!pending) {
      return snapshot
    }
    return Object.freeze({
      ...(snapshot && typeof snapshot === "object" ? snapshot : {}),
      strategyId: participant.strategyId,
      status: "PENDING",
      pendingOperation: true,
      operation: pending.operation,
      startedAt: pending.startedAt,
      timeoutMs: pending.timeoutMs,
      elapsedMs: pending.elapsedMs,
    })
  }))
}

export function createStrategyShutdownCoordinator({
  participants = [],
  timeoutMs = DEFAULT_STRATEGY_SHUTDOWN_TIMEOUT_MS,
  now = Date.now,
  setTimeoutFn = setTimeout,
  clearTimeoutFn = clearTimeout,
  logger,
  shutdownCorrelationId,
} = {}) {
  validateStrategyShutdownCoordinator({
    participants,
    timeoutMs,
  })
  const state = {
    activeParticipantWaits: new Map(),
    shutdownRequestedAt: null,
    beginPromise: null,
    beginCompleted: false,
    beginError: null,
  }
  const beginShutdown = createBeginShutdownHandler({
    participants,
    state,
    now,
  })
  return Object.freeze({
    beginShutdown,
    waitUntilSafe: createWaitUntilSafeHandler({
      participants,
      state,
      timeoutMs,
      setTimeoutFn,
      clearTimeoutFn,
      now,
      beginShutdown,
      logger,
      shutdownCorrelationId,
    }),
    isSafeToShutdown: createSafetyPredicate({
      participants,
      state,
    }),
    getSafetySnapshot: createSafetySnapshotGetter({
      participants,
      state,
      now,
    }),
    getRegisteredStrategyIds: () => Object.freeze(
      participants.map((participant) => participant.strategyId),
    ),
  })
}
