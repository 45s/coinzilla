import { SystemCustomError } from "@coinzilla/utils"

class StrategyShutdownError extends SystemCustomError {
  constructor({ message,
    code,
    context = {},
    cause } = {}) {
    super(message, {
      code,
      context,
      ...(cause === undefined ? {} : { cause }),
    })
    this.name = "StrategyShutdownError"
  }
}

export function getParticipantSnapshot(participant) {
  if (typeof participant.getSafetySnapshot !== "function") {
    return undefined
  }
  try {
    return participant.getSafetySnapshot()
  } catch (error) {
    return Object.freeze({
      status: "UNKNOWN",
      error: Object.freeze({
        name: error?.name ?? "Error",
        message: error?.message ?? String(error),
        code: error?.code,
      }),
    })
  }
}

export function createStrategyShutdownError({
  message,
  code,
  strategyBlockers,
  pendingOperations = [],
  shutdownRequestedAt,
  now,
} = {}) {
  const error = new StrategyShutdownError({
    message,
    code,
    context: {
      strategyBlockerCount: strategyBlockers.length,
      pendingOperationCount: pendingOperations.length,
    },
  })
  error.strategyBlockers = strategyBlockers
  error.shutdownDiagnostics = Object.freeze({
    shutdownRequestedAt,
    elapsedMs: shutdownRequestedAt === null ? 0 : Math.max(0, now() - shutdownRequestedAt),
    strategyBlockers,
    pendingOperations,
  })
  return error
}

function resolveStrategyBlockerStatus({ error,
  reason } = {}) {
  if (error?.status) {
    return error.status
  }
  if (reason === "STRATEGY_SHUTDOWN_SAFETY_UNPROVEN" ||
    reason.startsWith("SHUTDOWN_SAFETY_REEVALUATION_LIMIT_EXCEEDED")) {
    return "BLOCKED"
  }
  return "FAILED"
}

function createNestedErrorSummary(error) {
  if (!error) {
    return null
  }
  let nestedErrors = []
  if (Array.isArray(error.errors)) {
    nestedErrors = error.errors
  } else if (error.cause instanceof Error) {
    nestedErrors = [error.cause]
  }
  return Object.freeze({
    name: error.name ?? "Error",
    code: error.code ?? null,
    message: error.message ?? String(error),
    errors: Object.freeze(nestedErrors.map((nestedError) => Object.freeze({
      name: nestedError.name ?? "Error",
      code: nestedError.code ?? null,
      message: nestedError.message ?? String(nestedError),
      symbol: nestedError.symbol ?? null,
      blockers: Object.freeze([...(nestedError.blockers ?? [])]),
    }))),
  })
}

function getStrategyBlockerIdentity(participant) {
  return participant?.strategyId ?? "UNKNOWN_STRATEGY"
}

function getStrategyBlockerReason({ reason,
  error } = {}) {
  return reason ?? error?.code ?? "STRATEGY_SHUTDOWN_PARTICIPANT_FAILED"
}

function getStrategyBlockerErrorDetails(error) {
  return {
    message: error?.message ?? "Strategy shutdown participant did not prove safety",
    cause: createNestedErrorSummary(error?.cause),
    operation: error?.operation ?? "waitUntilSafe",
    pendingOperation: error?.pendingOperation === true,
    timeoutMs: error?.timeoutMs,
    elapsedMs: error?.elapsedMs,
  }
}

function getSafetySnapshotMarkets(safetySnapshot) {
  return safetySnapshot?.markets ?? []
}

export function createStrategyBlocker({
  participant,
  error,
  reason,
} = {}) {
  const strategyId = getStrategyBlockerIdentity(participant)
  const blockerReason = getStrategyBlockerReason({
    reason,
    error,
  })
  const safetySnapshot = getParticipantSnapshot(participant)
  const errorDetails = getStrategyBlockerErrorDetails(error)
  return Object.freeze({
    strategyId,
    status: resolveStrategyBlockerStatus({
      error,
      reason: blockerReason,
    }),
    reason: blockerReason,
    ...errorDetails,
    safetySnapshot,
    markets: getSafetySnapshotMarkets(safetySnapshot),
  })
}
export function createParticipantTimeoutError({ participant,
  timeoutMs,
  now,
  startedAt } = {}) {
  const error = new StrategyShutdownError({
    message: "Strategy shutdown participant exceeded its safety deadline",
    code: "STRATEGY_SHUTDOWN_PARTICIPANT_TIMED_OUT",
    context: {
      strategyId: participant.strategyId,
      timeoutMs,
      elapsedMs: Math.max(0, now() - startedAt),
    },
  })
  error.status = "TIMED_OUT"
  error.operation = "waitUntilSafe"
  error.pendingOperation = true
  error.strategyId = participant.strategyId
  error.timeoutMs = timeoutMs
  error.elapsedMs = Math.max(0, now() - startedAt)
  return error
}

export function createPendingParticipantWaitError({ participant,
  pending,
  now } = {}) {
  const error = new StrategyShutdownError({
    message: "A previous strategy shutdown participant safety operation is still pending",
    code: "STRATEGY_SHUTDOWN_PARTICIPANT_STILL_RUNNING",
    context: {
      strategyId: participant.strategyId,
      timeoutMs: pending.timeoutMs,
      elapsedMs: Math.max(0, now() - pending.startedAt),
    },
  })
  error.status = "PENDING"
  error.operation = "waitUntilSafe"
  error.pendingOperation = true
  error.strategyId = participant.strategyId
  error.timeoutMs = pending.timeoutMs
  error.elapsedMs = Math.max(0, now() - pending.startedAt)
  return error
}

export function createParticipantResultError({ participant,
  result } = {}) {
  const cause = result?.errors?.[0]
  const error = new StrategyShutdownError({
    message: cause?.message ?? "Strategy shutdown participant did not confirm safe shutdown",
    code: "STRATEGY_SHUTDOWN_SAFETY_UNPROVEN",
    context: { strategyId: participant.strategyId },
    cause,
  })
  error.status = "BLOCKED"
  error.operation = "waitUntilSafe"
  error.strategyId = participant.strategyId
  return error
}
