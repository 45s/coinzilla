import { mapAccountSnapshotCapturedData } from "../../application/events/lifecycle-event-dtos.js"
import { recordAccountSnapshotCaptured } from "../../use-cases/record-account-reconciliation-facts.js"


export function withRecoveryFailure({ error, category, stage, retryable }) {
  const normalized = error instanceof Error ? error : new Error(String(error), {
    cause: error,
  })
  normalized.recoveryFailure = normalized.recoveryFailure ?? {
    category,
    stage,
    retryable,
  }
  return normalized
}


function resolveAuditFlushFailure({ flushed, stage }) {
  const failure = flushed?.recoveryFailure
  if (failure?.category === "DURABILITY" && failure?.stage === "JOURNAL_WRITE_FAILURE" && failure?.retryable === false) { return failure }
  if (failure?.category === "DURABILITY" && failure?.stage === "JOURNAL_FLUSH_FAILURE" && failure?.retryable === true) { return failure }
  return {
    category: "DURABILITY",
    stage: `${stage  }_UNCLASSIFIED`,
    retryable: false,
  }
}


export function createAuditFlushError({
  flushed,
  message,
  stage,
}) {
  const failure = resolveAuditFlushFailure({ flushed,
stage })
  const cause = flushed?.errors?.find?.((error) => error instanceof Error)
  const error = cause ? new Error(message, {
    cause,
  }) : new Error(message)
  return withRecoveryFailure({
  error,
  category: failure.category,
  stage: failure.stage,
  retryable: failure.retryable,
})
}


export function logSystem({ logger, ...data }) {
  if (typeof logger?.system === "function") {
    logger.system(data)
    return
  }
  logger?.info?.(data)
}


export function createAccountSnapshotAuditPayload({
  phase,
  snapshot,
  allowedAssetCodes,
  auditStatus,
  auditReasons,
}) {
  let dataResult
  try {
    dataResult = mapAccountSnapshotCapturedData({
      phase,
      snapshot,
      allowedAssetCodes,
      auditStatus,
      auditReasons,
    })
  } catch (error) {
    throw withRecoveryFailure({
  error,
  category: "ACCOUNTING_INTEGRITY",
  stage: "ACCOUNT_SNAPSHOT_AUDIT_PAYLOAD",
  retryable: false,
})
  }
  if (!dataResult?.ok) {
    throw withRecoveryFailure({
  error: dataResult?.errors?.[0] ?? new Error("Account snapshot audit payload is invalid"),
  category: "ACCOUNTING_INTEGRITY",
  stage: "ACCOUNT_SNAPSHOT_AUDIT_PAYLOAD",
  retryable: false,
})
  }
  return dataResult
}


export async function persistAccountSnapshotAudit({
  operationalStateStore,
  data,
}) {
  if (!operationalStateStore) {
    return
  }
  const durable = await recordAccountSnapshotCaptured({
    operationalStateStore,
    data,
  })
  if (durable?.ok !== true || durable.data?.durable !== true) {
    const cause = durable?.errors?.[0] ?? new Error("Account snapshot durable fact was not committed")
    throw withRecoveryFailure({
  error: new Error(`Unable to durably persist account snapshot: ${  cause.message ?? String(cause)}`, {
        cause,
      }),
  category: "DURABILITY",
  stage: "ACCOUNT_SNAPSHOT_DURABLE_FACT",
  retryable: false,
})
  }
}


function logClosingJournalBarrier({
  logger,
  runtimeSessionId,
  monotonicNow,
  startedAt,
  phaseStatus,
  failureReason,
}) {
  logSystem({ logger,
    message: `Harvester shutdown phase ${  phaseStatus.toLowerCase()}`,
    shutdownPhase: "JOURNAL_DURABILITY_BARRIER",
    phaseStatus,
    phase: "CLOSING",
    shutdownCorrelationId: runtimeSessionId ?? null,
    ...(startedAt === undefined ? {} : { durationMs: Math.max(0, monotonicNow() - startedAt) }),
    ...(failureReason ? { failureReason } : {}),
  })
}


function throwMissingAccountSnapshotFlushCapability({ phase, logger, runtimeSessionId }) {
  if (phase === "CLOSING") {
    logSystem({ logger,
      message: "Harvester shutdown phase failed",
      shutdownPhase: "JOURNAL_DURABILITY_BARRIER",
      phaseStatus: "FAILED",
      phase: "CLOSING",
      shutdownCorrelationId: runtimeSessionId ?? null,
      failureReason: "JOURNAL_FLUSH_CAPABILITY_MISSING",
    })
  }
  throw withRecoveryFailure({
  error: new Error("Harvester startup requires a durable Journal flush before market subscriptions"),
  category: "ACCOUNTING_INTEGRITY",
  stage: "ACCOUNT_SNAPSHOT_AUDIT_FLUSH_CAPABILITY",
  retryable: false,
})
}


function throwAccountSnapshotFlushException({ error, isClosing, logger, runtimeSessionId, monotonicNow, startedAt }) {
  if (isClosing) {
    logClosingJournalBarrier({
      logger,
      runtimeSessionId,
      monotonicNow,
      startedAt,
      phaseStatus: "FAILED",
      failureReason: error?.recoveryFailure?.stage ?? error?.code ?? error?.name ?? "JOURNAL_FLUSH_FAILED",
    })
  }
  throw withRecoveryFailure({
  error,
  category: "DURABILITY",
  stage: "ACCOUNT_SNAPSHOT_AUDIT_FLUSH_UNCLASSIFIED",
  retryable: false,
})
}


function throwNonDurableAccountSnapshotFlush({ flushed, phase, isClosing, logger, runtimeSessionId, monotonicNow, startedAt }) {
  if (isClosing) {
    logClosingJournalBarrier({
      logger,
      runtimeSessionId,
      monotonicNow,
      startedAt,
      phaseStatus: "FAILED",
      failureReason: flushed?.recoveryFailure?.stage ?? "JOURNAL_FLUSH_NOT_DURABLE",
    })
  }
  const details = flushed?.errors?.map((error) => error?.message ?? String(error)).join("; ")
  throw createAuditFlushError({
    flushed,
    message: `Unable to durably persist ${  phase  } account snapshot${  details ? `: ${  details}` : ""}`,
    stage: "ACCOUNT_SNAPSHOT_AUDIT_FLUSH",
  })
}


export async function flushAccountSnapshotAudit({
  eventPublisher,
  phase,
  logger,
  runtimeSessionId,
  monotonicNow,
}) {
  if (typeof eventPublisher?.flush !== "function") {
    throwMissingAccountSnapshotFlushCapability({ phase,
logger,
runtimeSessionId })
  }

  const startedAt = monotonicNow()
  const isClosing = phase === "CLOSING"
  if (isClosing) {
    logSystem({ logger,
      message: "Harvester shutdown phase started",
      shutdownPhase: "JOURNAL_DURABILITY_BARRIER",
      phaseStatus: "STARTED",
      phase: "CLOSING",
      shutdownCorrelationId: runtimeSessionId ?? null,
    })
  }

  let flushed
  try {
    flushed = await eventPublisher.flush()
  } catch (error) {
    throwAccountSnapshotFlushException({
      error,
      isClosing,
      logger,
      runtimeSessionId,
      monotonicNow,
      startedAt,
    })
  }

  if (flushed?.ok !== true || flushed?.durable !== true) {
    throwNonDurableAccountSnapshotFlush({
      flushed,
      phase,
      isClosing,
      logger,
      runtimeSessionId,
      monotonicNow,
      startedAt,
    })
  }

  if (isClosing) {
    logClosingJournalBarrier({
      logger,
      runtimeSessionId,
      monotonicNow,
      startedAt,
      phaseStatus: "COMPLETED",
    })
  }
}
