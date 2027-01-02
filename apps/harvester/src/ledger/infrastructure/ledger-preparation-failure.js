import { describeProcessError } from "./ledger-storage-health-errors.js"
import { unavailable } from "./ledger-storage-health.js"

function resolveInitializationOperation(error) {
  return error?.operation ?? "initialize"
}

function resolveLedgerPreparationFailure({ error, providerName } = {}) {
  const hasStableCode = typeof error?.code === "string"
    && (error.code.startsWith("LEDGER_") || error.code.startsWith("HARVESTER_PERSISTENCE_"))
  const code = hasStableCode
    ? error.code
    : `LEDGER_${providerName.toUpperCase()}_UNAVAILABLE`
  const isMisconfigured = error?.code === "LEDGER_SQLITE_TRADING_MODE_INVALID"
    || error?.code?.startsWith("HARVESTER_PERSISTENCE_")
  return {
    code,
    state: isMisconfigured ? "misconfigured" : "initialization_failed",
  }
}

export async function createLedgerPreparationFailure({
  error,
  lifecycle,
  logger,
  providerName,
  databaseName,
  profile,
  persistenceComposition,
}) {
  const cleanupErrors = await lifecycle.closeAll()
  for (const cleanupError of cleanupErrors) {
    logger?.error?.({
      message: "Ledger persistence cleanup failed after provider preparation error.",
      component: "ledger-persistence",
      stage: "PREPARATION_CLEANUP",
      error: describeProcessError(cleanupError),
    })
  }
  const failure = resolveLedgerPreparationFailure({
    error,
    providerName,
  })
  return unavailable({
    code: failure.code,
    state: failure.state,
    databaseName: databaseName ?? null,
    cause: error,
    operation: resolveInitializationOperation(error),
    providerName,
    persistenceComposition,
    required: profile.required,
  })
}
