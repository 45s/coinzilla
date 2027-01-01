import { StrategyId } from "../../../../../shared/domain/strategy-ids.js"
import { ConservativeStrategyError,
  CONSERVATIVE_STRATEGY_ERROR_CODES } from "../../domain/strategy-error.js"
import { awaitWithShutdownSignal,
  getAbortStageStatus,
  throwIfShutdownAborted,
  createStageBlocker,
  updateStageDiagnostics } from "./stage-execution.js"
import { flushJournal } from "./journal-flush.js"
import { reconcileOwnedOrders,
  reconcileRecoverySells } from "./recovery-sell-reconciliation.js"
import { auditRecoverySellCoverage } from "./recovery-sell-coverage.js"


function getExternalBlockers({ getShutdownBlockers,
  symbol } = {}) {
  try {
    const blockers = getShutdownBlockers({ symbol })
    return (Array.isArray(blockers) ? blockers : [blockers])
      .filter((blocker) => blocker !== undefined && blocker !== null && blocker !== "")
  } catch (error) {
    return [createStageBlocker({
      stage: "SHUTDOWN_BLOCKER_INSPECTION",
      error,
    })]
  }
}


function getMarketBlockers({ snapshot,
  symbol } = {}) {
  const market = snapshot.markets.find((entry) => entry.symbol === symbol)
  return market?.blockers ?? ["MARKET_SAFETY_MARKER_MISSING"]
}


export function createMarketSafetyError({ symbol,
  blockers } = {}) {
  const resolvedBlockers = Array.isArray(blockers) ? blockers : [blockers]
  return new ConservativeStrategyError({
    message: `Conservative shutdown safety is not proven for ${symbol}: ${resolvedBlockers.join(", ")}`,
    code: CONSERVATIVE_STRATEGY_ERROR_CODES.SHUTDOWN_SAFETY_UNPROVEN,
    context: {
      symbol,
      blockers: resolvedBlockers.join("|"),
      blockerCount: resolvedBlockers.length,
    },
  })
}


function createFailureDiagnosticIdentity({ error }) {
  const cause = error.cause ?? error
  return {
    failureCode: cause.code ?? error.code ?? null,
    failureName: cause.name ?? error.name ?? "Error",
    failureReason: typeof cause.reason === "string" ? cause.reason : null,
    retryable: typeof cause.retryable === "boolean" ? cause.retryable : null,
    timeoutMs: Number.isFinite(cause.timeoutMs) ? cause.timeoutMs : null,
    safetyFailureCode: error.code ?? null,
  }
}


function emitMarketSafetyAuditFailureDiagnostic({
  logger,
  symbol,
  error,
  shutdownCorrelationId,
} = {}) {
  try {
    logger?.debug?.({
      message: "Conservative market shutdown safety audit failed",
      diagnosticArea: "CONSERVATIVE_SHUTDOWN",
      diagnosticEvent: "CONSERVATIVE_SHUTDOWN_MARKET_SAFETY_AUDIT_FAILED",
      shutdownCorrelationId: shutdownCorrelationId ?? null,
      shutdownStage: "SHUTDOWN_SAFETY_AUDIT",
      strategyId: StrategyId.COIN_GRABBER,
      symbol,
      ...createFailureDiagnosticIdentity({ error }),
    })
  } catch {
    // Shutdown diagnostics are best-effort and cannot change the safety decision.
  }
}


function emitMarketSafetyUnprovenDiagnostic({
  logger,
  symbol,
  blockers,
  safety,
  marketSnapshot,
  shutdownCorrelationId,
} = {}) {
  try {
    logger?.debug?.({
      message: "Conservative market shutdown safety evidence",
      diagnosticArea: "CONSERVATIVE_SHUTDOWN",
      diagnosticEvent: "CONSERVATIVE_SHUTDOWN_MARKET_SAFETY_UNPROVEN",
      shutdownCorrelationId: shutdownCorrelationId ?? null,
      shutdownStage: "SHUTDOWN_SAFETY_AUDIT",
      strategyId: StrategyId.COIN_GRABBER,
      symbol,
      blockers,
      shutdownSafetyRevision: safety.data.revision,
      marketRevision: marketSnapshot?.revision ?? null,
      marketSafetyDiagnostics: marketSnapshot?.diagnostics ?? null,
    })
  } catch {
    // Shutdown diagnostics are best-effort and cannot change the safety decision.
  }
}


function emitMarketSafetyError({ logger, record } = {}) {
  try {
    logger?.error?.(record)
  } catch {
    // Logging is best-effort and cannot change the shutdown safety result.
  }
}


function emitMarketSafetyInfo({ logger, record } = {}) {
  try {
    logger?.info?.(record)
  } catch {
    // Logging is best-effort and cannot change the shutdown safety result.
  }
}


function createMarketSafetyAuditFailureResult({
  safety,
  symbol,
  logger,
  shutdownCorrelationId,
} = {}) {
  const cause = safety?.errors?.[0]
  const error = cause instanceof ConservativeStrategyError
    ? cause
    : new ConservativeStrategyError({
      message: `Conservative market safety assessment failed for ${symbol}${cause?.message ? `: ${cause.message}` : ""}`,
      code: CONSERVATIVE_STRATEGY_ERROR_CODES.SHUTDOWN_SAFETY_AUDIT_FAILED,
      context: { symbol },
      ...(cause === undefined ? {} : { cause }),
    })
  emitMarketSafetyAuditFailureDiagnostic({
    logger,
    symbol,
    error,
    shutdownCorrelationId,
  })
  emitMarketSafetyError({
    logger,
    record: {
      message: "Conservative market shutdown safety assessment failed",
      diagnosticArea: "CONSERVATIVE_SHUTDOWN",
      diagnosticEvent: "CONSERVATIVE_SHUTDOWN_MARKET_SAFETY_AUDIT_FAILED",
      shutdownCorrelationId: shutdownCorrelationId ?? null,
      shutdownStage: "SHUTDOWN_SAFETY_AUDIT",
      strategyId: StrategyId.COIN_GRABBER,
      symbol,
      ...createFailureDiagnosticIdentity({ error }),
      error,
    },
  })
  return {
    ok: false,
    blockers: [error.message],
    failure: {
      ...createFailureDiagnosticIdentity({ error }),
      message: error.message,
    },
  }
}


function createMarketSafetyUnprovenResult({
  safety,
  symbol,
  logger,
  marketSnapshot,
  marketBlockers,
  shutdownCorrelationId,
} = {}) {
  emitMarketSafetyUnprovenDiagnostic({
    logger,
    symbol,
    blockers: marketBlockers,
    safety,
    marketSnapshot,
    shutdownCorrelationId,
  })
  emitMarketSafetyError({
    logger,
    record: {
      message: "Conservative market is not safe to shut down",
      diagnosticArea: "CONSERVATIVE_SHUTDOWN",
      diagnosticEvent: "CONSERVATIVE_SHUTDOWN_MARKET_SAFETY_UNPROVEN",
      shutdownCorrelationId: shutdownCorrelationId ?? null,
      shutdownStage: "SHUTDOWN_SAFETY_AUDIT",
      strategyId: StrategyId.COIN_GRABBER,
      symbol,
      blockers: marketBlockers,
      blockerCount: marketBlockers.length,
      shutdownSafetyRevision: safety.data.revision,
      marketRevision: marketSnapshot?.revision ?? null,
      marketSafetyDiagnostics: marketSnapshot?.diagnostics ?? null,
    },
  })
  return {
    ok: false,
    blockers: marketBlockers,
    ...(marketSnapshot?.diagnostics === undefined
      ? {}
      : { marketSafetyDiagnostics: marketSnapshot.diagnostics }),
    ...(safety.data.revision === undefined
      ? {}
      : { shutdownSafetyRevision: safety.data.revision }),
    ...(marketSnapshot?.revision === undefined
      ? {}
      : { marketRevision: marketSnapshot.revision }),
  }
}


function createMarketSafetyResult({
  safety,
  symbol,
  logger,
  shutdownCorrelationId,
} = {}) {
  if (safety?.ok !== true) {
    return createMarketSafetyAuditFailureResult({
      safety,
      symbol,
      logger,
      shutdownCorrelationId,
    })
  }
  const marketSnapshot = safety.data.markets.find((market) => market.symbol === symbol)
  const marketBlockers = getMarketBlockers({
    snapshot: safety.data,
    symbol,
  })
  if (marketBlockers.length > 0) {
    return createMarketSafetyUnprovenResult({
      safety,
      symbol,
      logger,
      marketSnapshot,
      marketBlockers,
      shutdownCorrelationId,
    })
  }
  emitMarketSafetyInfo({
    logger,
    record: {
      message: "Conservative market is safe to shut down",
      strategyId: StrategyId.COIN_GRABBER,
      symbol,
      shutdownSafetyRevision: safety.data.revision,
    },
  })
  return {
    ok: true,
    blockers: [],
  }
}


async function assessMarketSafety({
  engine,
  symbol,
  blockers,
  reconciliationComplete,
  journalDurable,
  coverageResult,
  getShutdownBlockers,
  logger,
  signal,
  stageDiagnostics,
} = {}) {
  const stage = "SHUTDOWN_SAFETY_AUDIT"
  updateStageDiagnostics({
    stageDiagnostics,
    symbol,
    stage,
    status: "STARTED",
  })
  try {
    throwIfShutdownAborted(signal)
  } catch (error) {
    updateStageDiagnostics({
      stageDiagnostics,
      symbol,
      stage,
      status: getAbortStageStatus(signal),
      error,
    })
    throw error
  }
  blockers.push(...getExternalBlockers({
    getShutdownBlockers,
    symbol,
  }))
  const safety = await awaitWithShutdownSignal({
    operation: () => engine.auditShutdownSafety({
      symbol,
      reconciliationComplete,
      journalDurable,
      coverageResult,
      externalBlockers: blockers,
    }),
    signal,
  })
  throwIfShutdownAborted(signal)
  updateStageDiagnostics({
    stageDiagnostics,
    symbol,
    stage,
    status: safety?.ok === true ? "COMPLETED" : "FAILED",
    error: safety?.errors?.[0],
  })
  return createMarketSafetyResult({
    safety,
    symbol,
    logger,
    shutdownCorrelationId: stageDiagnostics.shutdownCorrelationId,
  })
}


async function reconcileAndAuditMarketOrders({
  engine,
  symbol,
  blockers,
  reconciliationBlockers,
  drainUserDataEvents,
  signal,
  stageDiagnostics,
  getPriceRefreshTimeoutMs,
} = {}) {
  await reconcileOwnedOrders({
    engine,
    symbol,
    blockers,
    reconciliationBlockers,
    drainUserDataEvents,
    signal,
    stageDiagnostics,
  })
  await reconcileRecoverySells({
    engine,
    symbol,
    blockers,
    reconciliationBlockers,
    drainUserDataEvents,
    signal,
    stageDiagnostics,
    getPriceRefreshTimeoutMs,
  })
  return auditRecoverySellCoverage({
    engine,
    symbol,
    blockers,
    drainUserDataEvents,
    signal,
    stageDiagnostics,
    getPriceRefreshTimeoutMs,
  })
}


export async function secureMarket({
  engine,
  eventPublisher,
  drainUserDataEvents,
  getShutdownBlockers,
  logger,
  symbol,
  initialDrainBlockers,
  signal,
  stageDiagnostics,
  getPriceRefreshTimeoutMs,
} = {}) {
  const blockers = [...initialDrainBlockers]
  const reconciliationBlockers = [...initialDrainBlockers]
  const coverageResult = await reconcileAndAuditMarketOrders({
    engine,
    symbol,
    blockers,
    reconciliationBlockers,
    drainUserDataEvents,
    signal,
    stageDiagnostics,
    getPriceRefreshTimeoutMs,
  })
  const journal = await flushJournal({
    eventPublisher,
    signal,
    symbol,
    stageDiagnostics,
  })
  blockers.push(...journal.blockers)

  return assessMarketSafety({
    engine,
    symbol,
    blockers,
    reconciliationComplete: reconciliationBlockers.length === 0,
    journalDurable: journal.durable,
    coverageResult,
    getShutdownBlockers,
    logger,
    signal,
    stageDiagnostics,
  })
}
