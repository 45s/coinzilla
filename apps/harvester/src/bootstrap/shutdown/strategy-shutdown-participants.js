import {
  createStrategyShutdownError,
  createStrategyBlocker,
} from "./strategy-shutdown-participant-errors.js"
import { waitForParticipantWithDeadline } from "./strategy-shutdown-participant-wait.js"

export { getParticipantSnapshot } from "./strategy-shutdown-participant-errors.js"

export function getPendingParticipantWait({ activeParticipantWaits,
  strategyId,
  now } = {}) {
  const pending = activeParticipantWaits.get(strategyId)
  if (!pending) {
    return undefined
  }
  const elapsedMs = Math.max(0, now() - pending.startedAt)
  return Object.freeze({
    strategyId,
    status: pending.timedOut === true || elapsedMs >= pending.timeoutMs
      ? "TIMED_OUT"
      : "PENDING",
    operation: "waitUntilSafe",
    pendingOperation: true,
    startedAt: pending.startedAt,
    timeoutMs: pending.timeoutMs,
    elapsedMs,
  })
}

function getPendingParticipantOperations({ activeParticipantWaits,
  now } = {}) {
  return Object.freeze(
    [...activeParticipantWaits.keys()].map((strategyId) =>
      getPendingParticipantWait({
        activeParticipantWaits,
        strategyId,
        now,
      })),
  )
}

function getPendingParticipantOperations({ activeParticipantWaits,
  now } = {}) {
  return Object.freeze(
    [...activeParticipantWaits.keys()].map((strategyId) =>
      getPendingParticipantWait({
        activeParticipantWaits,
        strategyId,
        now,
      })),
  )
}

export async function waitForStrategyShutdownParticipants({
  participants,
  signal,
  timeoutMs,
  setTimeoutFn,
  clearTimeoutFn,
  activeParticipantWaits,
  shutdownRequestedAt,
  now,
  logger,
  shutdownCorrelationId,
} = {}) {
  const results = await Promise.allSettled(participants.map((participant) =>
    waitForParticipantWithDeadline({
      participant,
      signal,
      timeoutMs,
      setTimeoutFn,
      clearTimeoutFn,
      activeParticipantWaits,
      now,
      logger,
      shutdownCorrelationId,
    })))
  const strategyBlockers = [...results.entries()].flatMap(([index, result]) => {
    if (result.status === "fulfilled") {
      return []
    }
    return [createStrategyBlocker({
      participant: participants[index],
      error: result.reason,
    })]
  })
  if (strategyBlockers.length > 0) {
    throw createStrategyShutdownError({
      message: "Harvester shutdown was incomplete: strategy shutdown safety could not be proven for every enabled strategy",
      code: "STRATEGY_SHUTDOWN_SAFETY_UNPROVEN",
      strategyBlockers,
      pendingOperations: getPendingParticipantOperations({
        activeParticipantWaits,
        now,
      }),
      shutdownRequestedAt,
      now,
    })
  }
  return {
    ok: true,
    participants: results.map((result) => result.value),
  }
}

function resolveBeginShutdownResults({
  results,
  participants,
  activeParticipantWaits,
  shutdownRequestedAt,
  now,
} = {}) {
  const strategyBlockers = [...results.entries()].flatMap(([index, result]) => {
    if (result.status === "fulfilled") {
      return []
    }
    return [createStrategyBlocker({
      participant: participants[index],
      error: result.reason,
      reason: "STRATEGY_SHUTDOWN_BEGIN_FAILED",
    })]
  })
  if (strategyBlockers.length > 0) {
    throw createStrategyShutdownError({
      message: "Strategy shutdown could not begin for every enabled strategy",
      code: "STRATEGY_SHUTDOWN_BEGIN_FAILED",
      strategyBlockers,
      pendingOperations: getPendingParticipantOperations({
        activeParticipantWaits,
        now,
      }),
      shutdownRequestedAt,
      now,
    })
  }
  return { ok: true }
}

export function createBeginShutdownOperation({
  participants,
  activeParticipantWaits,
  shutdownRequestedAt,
  now,
} = {}) {
  const immediateResults = participants.map((participant) => {
    try {
      return {
        status: "fulfilled",
        value: participant.beginShutdown(),
      }
    } catch (reason) {
      return {
        status: "rejected",
        reason,
      }
    }
  })
  const hasPendingBegin = immediateResults.some((result) =>
    result.status === "fulfilled" &&
    result.value !== null &&
    typeof result.value === "object" &&
    typeof result.value.then === "function")
  if (!hasPendingBegin) {
    try {
      return {
        completed: true,
        promise: Promise.resolve(resolveBeginShutdownResults({
          results: immediateResults,
          participants,
          activeParticipantWaits,
          shutdownRequestedAt,
          now,
        })),
      }
    } catch (error) {
      return {
        completed: true,
        error,
        promise: Promise.reject(error),
      }
    }
  }
  const promise = Promise.allSettled(immediateResults.map((result) =>
    result.status === "fulfilled" ? result.value : Promise.reject(result.reason)))
    .then((results) => resolveBeginShutdownResults({
      results,
      participants,
      activeParticipantWaits,
      shutdownRequestedAt,
      now,
    }))
  return {
    completed: false,
    promise,
  }
}
