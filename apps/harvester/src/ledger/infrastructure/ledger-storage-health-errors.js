import { SystemCustomError } from "@coinzilla/utils"

export const HEALTH_COLLECTION = "ledger_health_probes"
const HEALTH_CLEANUP_TIMEOUT_MS = 4_000
const LEDGER_COLLECTIONS = Object.freeze([
  ["orders", "ledger_orders"],
  ["positions", "ledger_positions"],
  ["positionRebuilds", "ledger_position_rebuilds"],
  ["syncCursors", "ledger_history_sync_cursors"],
  ["syncStatuses", "ledger_sync_status"],
])

function resolveHealthProbeErrorCode({ operation, code, providerName = "mongodb" } = {}) {
  if (code) {
    return code
  }
  if (operation === "delete") {
    return `LEDGER_${providerName.toUpperCase()}_HEALTH_PROBE_CLEANUP_FAILED`
  }
  return `LEDGER_${providerName.toUpperCase()}_HEALTH_PROBE_FAILED`
}

class LedgerStorageHealthProbeError extends SystemCustomError {
  constructor({ operation, cause, code, providerName = "mongodb" } = {}) {
    super(`Ledger ${providerName === "mongodb" ? "MongoDB" : "SQLite"} health probe ${operation} operation failed.`, {
      code: resolveHealthProbeErrorCode({
        operation,
        code,
        providerName,
      }),
      context: {
        operation,
        collection: HEALTH_COLLECTION,
        providerName,
      },
      cause,
    })
    this.operation = operation
  }
}

export function normalizeDiagnosticCode(value) {
  if (typeof value === "string" && value.trim()) {
    return value
  }
  if (typeof value === "number" && Number.isFinite(value)) {
    return String(value)
  }
  return null
}

function redactDiagnosticText(value) {
  return String(value ?? "Unknown Ledger provider error")
    .replace(/mongodb(?:\+srv)?:\/\/[^\s"'<>]+/gi, "[REDACTED_MONGODB_URI]")
    .replace(/((?:password|passwd|pwd|token|secret)=)[^&\s]+/gi, "$1[REDACTED]")
}

export function describeErrorChain(error) {
  const pending = [error]
  const chain = []
  while (pending.length > 0 && chain.length < 10) {
    const current = pending.shift()
    if (!current) {
      continue
    }
    chain.push(Object.freeze({
      name: typeof current.name === "string" ? current.name : "Error",
      code: normalizeDiagnosticCode(current.code),
      message: redactDiagnosticText(current.message ?? current),
    }))
    if (current.cause) {
      pending.push(current.cause)
    }
    if (Array.isArray(current.errors)) {
      pending.push(...current.errors)
    }
  }
  return Object.freeze(chain)
}

export function describeProcessError(error) {
  const [description] = describeErrorChain(error)
  return description ?? {
    name: "Error",
    code: null,
    message: "Unknown Ledger provider error",
  }
}

export function logHealthFailure({ logger, error, operation, databaseName, latencyMs, providerName = "mongodb" } = {}) {
  try {
    logger?.error?.({
      message: `Ledger ${providerName === "mongodb" ? "MongoDB" : "SQLite"} CRUD health probe failed`,
      component: `ledger-${providerName}-health`,
      operation: error?.operation ?? operation,
      databaseName,
      latencyMs,
      errorName: typeof error?.name === "string" ? error.name : "Error",
      errorCode: error?.code ?? `LEDGER_${providerName.toUpperCase()}_HEALTH_CHECK_FAILED`,
      causeChain: describeErrorChain(error),
    })
  } catch {
    // Diagnostics must never interrupt Ledger reads or Harvester lifecycle.
  }
}

export function logHealthSuccess({ logger, databaseName, latencyMs, collections, providerName = "mongodb" } = {}) {
  try {
    logger?.info?.({
      message: `Ledger ${providerName === "mongodb" ? "MongoDB" : "SQLite"} CRUD health probe succeeded`,
      component: `ledger-${providerName}-health`,
      operation: "create-read-update-read-delete",
      databaseName,
      latencyMs,
      collections,
      probeCollection: HEALTH_COLLECTION,
    })
  } catch {
    // Diagnostics must never interrupt Ledger reads or Harvester lifecycle.
  }
}

function createCleanupFailure({ probeError, cleanupError, providerName = "mongodb" } = {}) {
  if (!probeError) {
    return cleanupError
  }
  if (!cleanupError) {
    return probeError
  }
  return new LedgerStorageHealthProbeError({
    operation: "delete",
    providerName,
    cause: new AggregateError(
      [probeError, cleanupError],
      "Ledger storage health probe and disposable record cleanup both failed",
      { cause: probeError },
    ),
  })
}

export function createHealthProbeFailure({ operation, cause, providerName }) {
  return new LedgerStorageHealthProbeError({
    operation,
    cause,
    providerName,
  })
}

export function throwHealthProbeFailures({ probeError, cleanupError, providerName }) {
  const error = createCleanupFailure({
    probeError,
    cleanupError,
    providerName,
  })
  if (error) {
    throw error
  }
}
