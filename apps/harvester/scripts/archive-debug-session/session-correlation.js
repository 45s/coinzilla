import { readArchiveSessionInventory, resolveArchiveRuntimeSelection, findMatchingArchiveSessions, resolveArchiveLogSelectionStatus, resolveArchiveLogSelectionReason, assignArchiveSessionSelectionReasons } from "./session-selection.js"

export function resolveRecoveryProcessIdentityStatus(selection) {
  const identity = selection.recoveryProcessIdentity
  if (!identity) {
    return "missing"
  }
  if (identity.runtimeSessionId !== selection.recoveryRuntimeSessionId) {
    return "mismatched"
  }
  const matchingSessions = selection.sessions.filter((session) =>
    session.runtimeSessionId === selection.recoveryRuntimeSessionId
  )
  if (matchingSessions.length === 0) {
    return "unverifiable"
  }
  if (matchingSessions.length > 1) {
    return "mismatched"
  }
  const [session] = matchingSessions
  if (Number.isSafeInteger(identity.processId) && session.processId !== identity.processId) {
    return "mismatched"
  }
  if (identity.startedAt && session.startedAt !== identity.startedAt) {
    return "mismatched"
  }
  if (identity.source?.commit && session.sourceRevision !== identity.source.commit) {
    return "mismatched"
  }
  return "matched"
}

export function createRuntimeCorrelationWarnings({
  recoveryCheckpoint,
  primarySelectedRuntime,
  runtimeCorrelationStatus,
  runtimeCorrelationConflicts,
} = {}) {
  const warnings = [...recoveryCheckpoint.processIdentityWarnings]
  if (runtimeCorrelationStatus === "stale") {
    warnings.push({
      code: "RECOVERY_FACTS_RUNTIME_STALE",
      runtimeSessionId: recoveryCheckpoint.runtimeSessionId,
      primaryRuntimeSessionId: primarySelectedRuntime?.runtimeSessionId ?? null,
      message: "The latest durable recovery facts belong to a different runtime; they remain attached to their original runtime and are not used to select trading logs.",
    })
  } else if (runtimeCorrelationStatus === "unverifiable") {
    warnings.push({
      code: "RECOVERY_FACTS_PROCESS_PROVENANCE_UNVERIFIABLE",
      runtimeSessionId: recoveryCheckpoint.runtimeSessionId,
      message: "Recovery-facts records exist, but their process identity cannot be validated against an archived runtime session.",
    })
  } else if (runtimeCorrelationStatus === "missing") {
    warnings.push({
      code: "RECOVERY_FACTS_MISSING_FOR_PRIMARY_RUNTIME",
      runtimeSessionId: primarySelectedRuntime?.runtimeSessionId ?? null,
      message: "No durable recovery facts are available for the primary selected runtime.",
    })
  }
  for (const conflict of runtimeCorrelationConflicts) {
    warnings.push({
      code: conflict.code,
      ...conflict,
      message: "Runtime identity provenance conflicts; no evidence is merged across the conflicting identities.",
    })
  }
  return warnings
}

export function createSessionEvidenceWarnings({ sessions, primarySelectedRuntime, status } = {}) {
  const warnings = []
  if (status === "ambiguous") {
    warnings.push({
      code: "MULTIPLE_MATCHING_LOG_SESSIONS",
      message: "Multiple Harvester log sessions carry the primary selected runtime ID; none is selected as the unique matching session.",
    })
  } else if (status === "incomplete") {
    warnings.push({
      code: "MATCHING_LOG_SESSION_INCOMPLETE",
      message: "A log session has the primary selected runtime ID, but its completion record does not prove complete log streams.",
    })
  } else if (status !== "matched") {
    warnings.push({
      code: "NO_MATCHING_TRADING_LOG_SESSION",
      message: `No unique complete Harvester log session matches primary runtime ${primarySelectedRuntime?.runtimeSessionId ?? "unknown"}.`,
    })
  }
  for (const session of sessions) {
    if (session.completionStatus === "stopped-unconfirmed") {
      warnings.push({
        code: "STOPPED_RUNTIME_COMPLETION_UNCONFIRMED",
        sessionName: session.sessionName,
        runtimeSessionId: session.runtimeSessionId,
        message: "The exact runtime PID is no longer alive and both log streams were captured, but process exit and logger flush are unconfirmed because both completion records are absent.",
      })
    }
    for (const warningCode of session.missingFieldWarnings) {
      warnings.push({
        code: `SESSION_${warningCode}`,
        sessionName: session.sessionName,
        runtimeSessionId: session.runtimeSessionId,
        message: `Session ${session.sessionName} has missing or incomplete evidence: ${warningCode}.`,
      })
    }
  }
  return warnings
}

export function createArchiveLogSelectionWarnings({
  sessions,
  recoveryCheckpoint,
  primarySelectedRuntime,
  runtimeCorrelationStatus,
  runtimeCorrelationConflicts,
  status,
} = {}) {
  return [
    ...createRuntimeCorrelationWarnings({
      recoveryCheckpoint,
      primarySelectedRuntime,
      runtimeCorrelationStatus,
      runtimeCorrelationConflicts,
    }),
    ...createSessionEvidenceWarnings({
      sessions,
      primarySelectedRuntime,
      status,
    }),
  ]
}

export function resolveRuntimeCorrelationStatus({
  runtimeSelection,
  recoveryCheckpoint,
  recoveryProcessIdentityStatus,
  runtimeCorrelationConflicts,
} = {}) {
  if (runtimeCorrelationConflicts.length > 0 || runtimeSelection.status === "conflict") {
    return "conflict"
  }
  if (recoveryCheckpoint.unattributedRecordSequences.length > 0) {
    return "unverifiable"
  }
  if (recoveryProcessIdentityStatus === "mismatched") {
    return "conflict"
  }
  if (recoveryProcessIdentityStatus !== "matched") {
    return "unverifiable"
  }
  if (!runtimeSelection.primarySelectedRuntime) {
    return "missing"
  }
  if (runtimeSelection.primarySelectedRuntime.runtimeSessionId === recoveryCheckpoint.runtimeSessionId) {
    return "matched"
  }
  return "stale"
}

export function createArchiveLogSelectionCorrelation({
  sessions,
  runtimeSelection,
  recoveryCheckpoint,
  activeProcessOwner,
} = {}) {
  const conflicts = [...runtimeSelection.conflicts]
  if (recoveryCheckpoint.runtimeSessionIds.length > 1) {
    conflicts.push({
      code: "MULTIPLE_RECOVERY_FACTS_RUNTIME_OWNERS",
      runtimeSessionIds: recoveryCheckpoint.runtimeSessionIds,
    })
  }
  const lockOwners = activeProcessOwner?.lockOwners ?? (activeProcessOwner ? [activeProcessOwner] : [])
  if (activeProcessOwner?.status === "conflict") {
    conflicts.push({
      code: "MULTIPLE_ACTIVE_PROCESS_LOCK_OWNERS",
      owners: activeProcessOwner.owners,
    })
  }
  const recoveryProcessIdentityStatus = resolveRecoveryProcessIdentityStatus({
    sessions,
    recoveryProcessIdentity: recoveryCheckpoint.processIdentity,
    recoveryRuntimeSessionId: recoveryCheckpoint.runtimeSessionId,
  })
  if (recoveryProcessIdentityStatus === "mismatched") {
    conflicts.push({
      code: "RECOVERY_PROCESS_IDENTITY_MISMATCH",
      runtimeSessionId: recoveryCheckpoint.runtimeSessionId,
      processIdentity: recoveryCheckpoint.processIdentity,
    })
  }
  const runtimeCorrelationStatus = resolveRuntimeCorrelationStatus({
    runtimeSelection,
    recoveryCheckpoint,
    recoveryProcessIdentityStatus,
    runtimeCorrelationConflicts: conflicts,
  })
  return {
    conflicts,
    lockOwners,
    recoveryProcessIdentityStatus,
    runtimeCorrelationStatus,
  }
}

export function createArchiveLogSelectionResultWarnings({
  sessions,
  recoveryCheckpoint,
  primarySelectedRuntime,
  runtimeCorrelationStatus,
  runtimeCorrelationConflicts,
  status,
  activeProcessOwner,
} = {}) {
  const warnings = createArchiveLogSelectionWarnings({
    sessions,
    recoveryCheckpoint,
    primarySelectedRuntime,
    runtimeCorrelationStatus,
    runtimeCorrelationConflicts,
    status,
  })
  if (activeProcessOwner?.status === "unverified") {
    warnings.push({
      code: "ACTIVE_PROCESS_LOCK_NAMESPACE_INCOMPLETE",
      owners: activeProcessOwner.owners,
      message: "The active process lock namespace pair is incomplete; process ownership is unverified.",
    })
  }
  return warnings
}

export function createArchiveLogSelectionResult({
  sessions,
  runtimeSelection,
  recoveryCheckpoint,
  activeProcessOwner,
  status,
  matchingRuntimeSessions,
} = {}) {
  const correlation = createArchiveLogSelectionCorrelation({
    sessions,
    runtimeSelection,
    recoveryCheckpoint,
    activeProcessOwner,
  })
  const matchingTradingLogsAvailable = Boolean(runtimeSelection.primarySelectedRuntime)
    && status === "matched"
    && runtimeSelection.conflicts.length === 0
  assignArchiveSessionSelectionReasons({
    sessions,
    primarySelectedRuntime: runtimeSelection.primarySelectedRuntime,
    recoveryCheckpoint,
    status,
    matchingTradingLogsAvailable,
  })
  const warnings = createArchiveLogSelectionResultWarnings({
    sessions,
    recoveryCheckpoint,
    primarySelectedRuntime: runtimeSelection.primarySelectedRuntime,
    runtimeCorrelationStatus: correlation.runtimeCorrelationStatus,
    runtimeCorrelationConflicts: correlation.conflicts,
    status,
    activeProcessOwner,
  })
  const primaryRuntimeSessionId = runtimeSelection.primarySelectedRuntime?.runtimeSessionId ?? null
  return {
    sessions,
    actualLatestRuntime: runtimeSelection.actualLatestRuntime,
    primarySelectedRuntime: runtimeSelection.primarySelectedRuntime,
    actualLatestRuntimeSessionId: runtimeSelection.actualLatestRuntime?.runtimeSessionId ?? null,
    primaryRuntimeSessionId,
    recoveryRuntimeSessionId: recoveryCheckpoint.runtimeSessionId,
    recoveryProcessIdentity: recoveryCheckpoint.processIdentity,
    recoveryProcessIdentityStatus: correlation.recoveryProcessIdentityStatus,
    runtimeCorrelationStatus: correlation.runtimeCorrelationStatus,
    runtimeCorrelationConflicts: correlation.conflicts,
    runtimeCorrelationUnverifiableSessions: runtimeSelection.unverifiableSessions,
    tradingMode: runtimeSelection.tradingMode,
    matchingSessionCandidates: matchingRuntimeSessions.map(({ sessionName }) => sessionName),
    runtimeTradingMode: runtimeSelection.primarySelectedRuntime?.environment ?? "unknown",
    matchingTradingLogsAvailable,
    logRuntimeSessionId: matchingTradingLogsAvailable ? primaryRuntimeSessionId : null,
    status,
    selectionReason: resolveArchiveLogSelectionReason({ status }),
    warnings,
    activeProcessOwner,
    unmatchedRuntimeSessionId: matchingTradingLogsAvailable
      ? null
      : primaryRuntimeSessionId ?? recoveryCheckpoint.runtimeSessionId,
  }
}

export async function findArchiveLogSessionSelection({
  sessionsDirectory,
  recoveryCheckpoint,
  activeProcessOwner,
  isProcessAlive,
  tradingMode,
} = {}) {
  const sessions = await readArchiveSessionInventory({
    sessionsDirectory,
    recoveryCheckpoint,
    activeProcessOwner,
    isProcessAlive,
  })
  const runtimeSelection = resolveArchiveRuntimeSelection({
    sessions,
    tradingMode,
  })
  const matchingRuntimeSessions = findMatchingArchiveSessions({
    sessions,
    primarySelectedRuntime: runtimeSelection.primarySelectedRuntime,
    fallbackRuntimeSessionId: recoveryCheckpoint.runtimeSessionId,
  })
  let status = resolveArchiveLogSelectionStatus({
    sessions,
    matchingRuntimeSessions: runtimeSelection.primarySelectedRuntime ? matchingRuntimeSessions : [],
    actualLatestRuntime: runtimeSelection.actualLatestRuntime,
  })
  if (runtimeSelection.conflicts.length > 0 && !runtimeSelection.primarySelectedRuntime) {
    status = "ambiguous"
  }
  return createArchiveLogSelectionResult({
    sessions,
    runtimeSelection,
    recoveryCheckpoint,
    activeProcessOwner,
    status,
    matchingRuntimeSessions,
  })
}
