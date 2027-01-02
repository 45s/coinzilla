import { createPersistenceHealthStatus } from "../../persistence/infrastructure/architecture/persistence-health.js"
import {
  describeErrorChain,
  logHealthFailure,
  logHealthSuccess,
  normalizeDiagnosticCode,
} from "./ledger-storage-health-errors.js"
import { runStorageHealthProbe } from "./ledger-storage-health-probe.js"

export function unavailable({
  code,
  state,
  databaseName = null,
  cause,
  operation,
  providerName = null,
  persistenceComposition,
  required = false,
} = {}) {
  const health = persistenceComposition?.reportHealth("ledger", {
    state,
    code,
    databaseName,
  }) ?? createPersistenceHealthStatus({
    profile: "ledger",
    provider: providerName ?? "mongodb",
    state,
    required,
    code,
    databaseName,
  })
  const diagnostic = cause === undefined
    ? null
    : Object.freeze({
      errorName: typeof cause?.name === "string" ? cause.name : "Error",
      errorCode: normalizeDiagnosticCode(cause?.code) ?? code,
      causeChain: describeErrorChain(cause),
    })
  return Object.freeze({
    available: false,
    code,
    provider: providerName,
    state,
    health,
    ...(cause === undefined ? {} : { cause }),
    getStorageStatus: async () => Object.freeze({
      ...health,
      configured: !["not_configured", "disabled"].includes(state),
      databaseName,
      checkedAt: new Date().toISOString(),
      latencyMs: null,
      collections: null,
      errorCode: code,
      failedOperation: cause === undefined ? null : operation ?? "initialize",
      diagnostic,
    }),
    close: async () => {},
  })
}

function createConnectedStorageStatus({
  persistenceComposition,
  providerName,
  required,
  databaseName,
  checkedAt,
  latencyMs,
  collections,
}) {
  const health = persistenceComposition?.reportHealth("ledger", {
    state: "connected",
    checkedAt,
    latencyMs,
    databaseName,
    collections,
  }) ?? createPersistenceHealthStatus({
    profile: "ledger",
    provider: providerName,
    required,
    state: "connected",
    checkedAt,
    latencyMs,
    databaseName,
    collections,
  })
  return Object.freeze({
    ...health,
    configured: true,
    databaseName,
    checkedAt,
    latencyMs,
    collections,
    errorCode: null,
  })
}

function createUnavailableStorageStatus({
  persistenceComposition,
  providerName,
  required,
  databaseName,
  checkedAt,
  latencyMs,
  operation,
  error,
}) {
  const errorCode = `LEDGER_${providerName.toUpperCase()}_HEALTH_CHECK_FAILED`
  const health = persistenceComposition?.reportHealth("ledger", {
    state: "unavailable",
    code: errorCode,
    checkedAt,
    latencyMs,
    databaseName,
  }) ?? createPersistenceHealthStatus({
    profile: "ledger",
    provider: providerName,
    required,
    state: "unavailable",
    code: errorCode,
    checkedAt,
    latencyMs,
    databaseName,
  })
  return Object.freeze({
    ...health,
    configured: true,
    databaseName,
    checkedAt,
    latencyMs,
    collections: null,
    errorCode,
    failedOperation: operation,
    diagnostic: Object.freeze({
      errorName: error?.name ?? "Error",
      errorCode: normalizeDiagnosticCode(error?.code) ?? errorCode,
      causeChain: describeErrorChain(error),
    }),
  })
}

export function createStorageStatusReader({
  database,
  databaseName,
  timeoutMs,
  logger,
  providerName = "mongodb",
  persistenceComposition,
  required = false,
} = {}) {
  return async function getStorageStatus() {
    const checkedAt = new Date().toISOString()
    const startedAt = Date.now()
    const deadline = startedAt + timeoutMs
    let operation = "create"
    const onOperation = (nextOperation) => {
      operation = nextOperation
    }
    try {
      const collections = await runStorageHealthProbe({
        database,
        deadline,
        providerName,
        onOperation,
      })
      const latencyMs = Date.now() - startedAt
      logHealthSuccess({ logger,
databaseName,
latencyMs,
collections,
providerName })
      return createConnectedStorageStatus({
        persistenceComposition,
        providerName,
        required,
        databaseName,
        checkedAt,
        latencyMs,
        collections,
      })
    } catch (error) {
      const latencyMs = Date.now() - startedAt
      logHealthFailure({ logger,
error,
operation,
databaseName,
latencyMs,
providerName })
      return createUnavailableStorageStatus({
        persistenceComposition,
        providerName,
        required,
        databaseName,
        checkedAt,
        latencyMs,
        operation: error?.operation ?? operation,
        error,
      })
    }
  }
}
