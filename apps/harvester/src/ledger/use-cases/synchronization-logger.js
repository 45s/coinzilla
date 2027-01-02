import {
  createRunningStatus,
  createSynchronizationStatusFields,
  resolveSynchronizationError,
} from "./synchronization-status.js"

function describeSynchronizationErrorChain(error) {
  const pending = [error]
  const chain = []
  while (pending.length > 0 && chain.length < 8) {
    const current = pending.shift()
    if (!current) {
      continue
    }
    chain.push({
      name: current.name ?? "Error",
      code: current.code ?? null,
    })
    if (current.cause) {
      pending.push(current.cause)
    }
    if (Array.isArray(current.errors)) {
      pending.push(...current.errors)
    }
  }
  return chain
}

function resolveSynchronizationErrorCode({ status, error } = {}) {
  return status?.errorCode ?? error?.code ?? null
}

export function logSynchronizationStart({ logger, input, scope, runId, startedAt, now } = {}) {
  logSynchronizationEvent({
    logger,
    level: "info",
    message: "Ledger history synchronization started",
    input,
    scope,
    status: createRunningStatus({
      runId,
      startedAt,
    }),
    startedAt,
    now,
  })
}

function createSynchronizationLogEntry({ message, scope, status, startedAt, now, error } = {}) {
  const entry = {
    message,
    component: "ledger-history-sync",
    runId: status?.runId,
    environment: scope.environment,
    ...scope.providerIdentity,
    durationMs: Math.max(0, now() - startedAt),
    ...createSynchronizationStatusFields(status),
    errorCode: resolveSynchronizationErrorCode({
      status,
      error,
    }),
  }
  if (error !== undefined) {
    entry.errorName = error?.name ?? "Error"
    entry.causeChain = describeSynchronizationErrorChain(error)
  }
  return entry
}

export function logSynchronizationEvent({ logger, level, ...details } = {}) {
  try {
    logger?.[level]?.(createSynchronizationLogEntry(details))
  } catch {
    // Ledger diagnostics must never interrupt broker-history synchronization.
  }
}

export function logSynchronizationOutcome({ logger, input, scope, status, startedAt, now, result } = {}) {
  let level = "error"
  let message = "Ledger history synchronization failed"
  if (status.status === "completed") {
    level = "info"
    message = "Ledger history synchronization completed"
  } else if (status.status === "partially_completed") {
    level = "warn"
    message = "Ledger history synchronization partially completed"
  }
  logSynchronizationEvent({
    logger,
    level,
    message,
    input,
    scope,
    status,
    startedAt,
    now,
    error: resolveSynchronizationError({ result }),
  })
}
