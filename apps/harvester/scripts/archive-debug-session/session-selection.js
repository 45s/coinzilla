import { lstat, readdir, path, UUID_PATTERN } from "./shared.js"
import { readOptionalSessionJson, createArchiveSessionMissingFieldWarnings, isHarvesterRuntimeSession, resolveArchiveSessionProcessId, createArchiveSessionEvidenceRecord } from "./session-evidence.js"

export function hasSupportedSessionEvidenceFiles(entries) {
  return entries.some((entry) =>
    /^(terminal|harvester|trace)\.log(?:\.\d+)*(?:\.gz)?$/i.test(entry)
    || /\.jsonl(?:\.gz)?$/i.test(entry)
    || /^(process-identity|process-completed|logger-flush-completed|log-streams-completed)\.json$/i.test(entry)
  )
}

export function resolveArchiveSessionEnvironment({ identity, sessionName } = {}) {
  if (identity) {
    const identityEnvironment = String(identity.environment ?? "").toLowerCase()
    return ["live", "testnet"].includes(identityEnvironment) ? identityEnvironment : "unknown"
  }
  const directoryEnvironment = String(sessionName ?? "").match(/(?:^|[_-])(live|testnet)$/i)
  return directoryEnvironment?.[1]?.toLowerCase() ?? "unknown"
}

export async function readArchiveSessionEvidence({
  sessionsDirectory,
  sessionName,
  recoveryCheckpoint,
  activeProcessOwner,
  isProcessAlive,
} = {}) {
  const sessionDirectory = path.join(sessionsDirectory, sessionName)
  const [identityResult, completionResult, loggerCompletionResult] = await Promise.all([
    readOptionalSessionJson(path.join(sessionDirectory, "process-identity.json")),
    readOptionalSessionJson(path.join(sessionDirectory, "process-completed.json")),
    readOptionalSessionJson(path.join(sessionDirectory, "log-streams-completed.json")),
  ])
  const { value: identity, error: identityError } = identityResult
  const { value: completion, error: completionError } = completionResult
  const { value: loggerCompletion, error: loggerCompletionError } = loggerCompletionResult
  const sessionEntries = await readdir(sessionDirectory)
  const environment = resolveArchiveSessionEnvironment({
    identity,
    sessionName,
  })
  const isHarvesterSession = isHarvesterRuntimeSession({ identity })
  const includeEvidence = isHarvesterSession || hasSupportedSessionEvidenceFiles(sessionEntries)
  const processId = resolveArchiveSessionProcessId({
    identity,
    recoveryCheckpoint,
  })
  const missingFieldWarnings = createArchiveSessionMissingFieldWarnings({
    identity,
    completion,
    loggerCompletion,
    identityError,
    completionError,
    loggerCompletionError,
  })
  if (isHarvesterSession && processId === null) {
    missingFieldWarnings.push("PROCESS_ID_MISSING")
  }
  if (environment === "unknown") {
    missingFieldWarnings.push("ENVIRONMENT_MISSING")
  }
  return createArchiveSessionEvidenceRecord({
    sessionName,
    identity,
    environment,
    completion,
    loggerCompletion,
    processId,
    missingFieldWarnings,
    isHarvesterSession,
    includeEvidence,
    activeProcessOwner,
    recoveryCheckpoint,
    isProcessAlive,
  })
}

export async function readArchiveSessionInventory({ sessionsDirectory, recoveryCheckpoint, activeProcessOwner, isProcessAlive } = {}) {
  const sessionNames = (await readdir(sessionsDirectory)).sort()
  const sessions = []
  for (const sessionName of sessionNames) {
    const entryPath = path.join(sessionsDirectory, sessionName)
    const entryStats = await lstat(entryPath)
    if (entryStats.isSymbolicLink() || !entryStats.isDirectory()) {
      throw new Error(`Expected logs/sessions/${sessionName} to be a real directory.`)
    }
    sessions.push(await readArchiveSessionEvidence({
      sessionsDirectory,
      sessionName,
      recoveryCheckpoint,
      activeProcessOwner,
      isProcessAlive,
    }))
  }
  return sessions
}

export function isValidArchiveRuntimeSession(session) {
  return session.include
    && session.application === "harvester"
    && session.formatVersion === 1
    && ["testnet", "live"].includes(String(session.identityEnvironment ?? "").toLowerCase())
    && UUID_PATTERN.test(session.runtimeSessionId ?? "")
    && Number.isFinite(Date.parse(session.startedAt ?? ""))
    && /^[a-f0-9]{40,64}$/i.test(session.sourceRevision ?? "")
    && ["testnet", "live"].includes(String(session.environment ?? "").toLowerCase())
}

export function selectLatestRuntimeCandidate({ candidates, role, conflicts } = {}) {
  if (candidates.length === 0) {
    return null
  }
  const latestStartedAt = Math.max(...candidates.map((session) => Date.parse(session.startedAt)))
  const latestCandidates = candidates.filter((session) => Date.parse(session.startedAt) === latestStartedAt)
  if (latestCandidates.length !== 1) {
    conflicts.push({
      code: "MULTIPLE_LATEST_RUNTIME_SESSIONS",
      role,
      runtimeSessionIds: [...new Set(latestCandidates.map((session) => session.runtimeSessionId))].sort(),
      sessionNames: latestCandidates.map((session) => session.sessionName).sort(),
    })
    return null
  }
  return latestCandidates[0]
}

export function collectRuntimeIdentityConflicts(identitySessions) {
  const conflicts = []
  const conflictingRuntimeIds = new Set()
  const identitiesByRuntimeId = new Map()
  const processOwners = new Map()
  for (const session of identitySessions) {
    const existingIdentity = identitiesByRuntimeId.get(session.runtimeSessionId)
    if (existingIdentity) {
      conflictingRuntimeIds.add(session.runtimeSessionId)
      conflicts.push({
        code: "DUPLICATE_RUNTIME_SESSION_IDENTITY",
        runtimeSessionId: session.runtimeSessionId,
        sessionNames: [existingIdentity.sessionName, session.sessionName].sort(),
      })
    } else {
      identitiesByRuntimeId.set(session.runtimeSessionId, {
        sessionName: session.sessionName,
      })
    }
    if (Number.isSafeInteger(session.processId) && session.processId > 0) {
      const processKey = `${session.processId}:${session.startedAt}`
      const existingProcessOwner = processOwners.get(processKey)
      if (existingProcessOwner && existingProcessOwner.runtimeSessionId !== session.runtimeSessionId) {
        conflictingRuntimeIds.add(session.runtimeSessionId)
        conflictingRuntimeIds.add(existingProcessOwner.runtimeSessionId)
        conflicts.push({
          code: "CONFLICTING_RUNTIME_IDS_FOR_PROCESS_START",
          processId: session.processId,
          startedAt: session.startedAt,
          runtimeSessionIds: [existingProcessOwner.runtimeSessionId, session.runtimeSessionId].sort(),
        })
      } else {
        processOwners.set(processKey, {
          runtimeSessionId: session.runtimeSessionId,
        })
      }
    }
  }
  return {
    conflicts,
    conflictingRuntimeIds,
  }
}

export function normalizeArchiveTradingMode(tradingMode) {
  const normalized = String(tradingMode ?? "").toLowerCase()
  return ["testnet", "live"].includes(normalized) ? normalized : null
}

export function resolveArchiveRuntimeSelection({ sessions, tradingMode } = {}) {
  const identitySessions = sessions.filter(isValidArchiveRuntimeSession)
  const { conflicts, conflictingRuntimeIds } = collectRuntimeIdentityConflicts(identitySessions)
  const unconflictedSessions = identitySessions.filter((session) => !conflictingRuntimeIds.has(session.runtimeSessionId))
  let actualLatestRuntime = null
  let primarySelectedRuntime = null
  if (conflicts.length === 0) {
    actualLatestRuntime = selectLatestRuntimeCandidate({
      candidates: unconflictedSessions,
      role: "actual-latest-runtime",
      conflicts,
    })
  }
  const normalizedTradingMode = normalizeArchiveTradingMode(tradingMode)
  const primaryCandidates = unconflictedSessions.filter((session) => {
    const processSucceededOrIncomplete = session.processOutcome?.status !== "failed"
    const hasValidatedPid = Number.isSafeInteger(session.processId) && session.processId > 0
    const matchesTradingMode = !normalizedTradingMode || session.environment === normalizedTradingMode
    return processSucceededOrIncomplete && hasValidatedPid && matchesTradingMode
  })
  if (conflicts.length === 0) {
    primarySelectedRuntime = selectLatestRuntimeCandidate({
      candidates: primaryCandidates,
      role: "primary-selected-runtime",
      conflicts,
    })
  }
  let status = "missing"
  if (conflicts.length > 0) {
    status = "conflict"
  } else if (primarySelectedRuntime) {
    status = "matched"
  }
  return {
    actualLatestRuntime,
    primarySelectedRuntime,
    conflicts,
    unverifiableSessions: sessions
      .filter((session) => session.include && !isValidArchiveRuntimeSession(session))
      .map((session) => session.relativePath),
    status,
    tradingMode: normalizedTradingMode,
  }
}

export function findMatchingArchiveSessions({ sessions, primarySelectedRuntime, fallbackRuntimeSessionId } = {}) {
  const candidateRuntimeSessionId = primarySelectedRuntime?.runtimeSessionId ?? fallbackRuntimeSessionId
  if (!candidateRuntimeSessionId) {
    return []
  }
  return sessions.filter((session) =>
    session.include && session.runtimeSessionId === candidateRuntimeSessionId
  )
}

export function resolveArchiveLogSelectionStatus({ sessions, matchingRuntimeSessions, actualLatestRuntime } = {}) {
  if (matchingRuntimeSessions.length > 1) {
    return "ambiguous"
  }
  if (matchingRuntimeSessions.length === 1) {
    const [matchingSession] = matchingRuntimeSessions
    if (!Number.isSafeInteger(matchingSession.processId) || matchingSession.processId <= 0) {
      return "incomplete"
    }
    if (["complete", "active", "stopped-unconfirmed"].includes(matchingSession.completionStatus)) {
      return "matched"
    }
    return "incomplete"
  }
  if (actualLatestRuntime && actualLatestRuntime.completionStatus !== "complete") {
    return "incomplete"
  }
  return sessions.some((session) => session.include) ? "mismatched" : "missing"
}

export function resolveArchiveLogSelectionReason({ status } = {}) {
  if (status === "matched") {
    return "validated-primary-runtime-match"
  }
  if (status === "ambiguous") {
    return "conflicting-runtime-identities"
  }
  if (status === "incomplete") {
    return "primary-runtime-session-incomplete"
  }
  return "no-validated-primary-runtime-session"
}

export function resolveSelectedRuntimeSessionReason(status) {
  if (status === "matched") {
    return "validated-primary-runtime-match"
  }
  if (status === "ambiguous") {
    return "ambiguous-primary-runtime-candidate"
  }
  return "primary-runtime-session-incomplete"
}

export function assignArchiveSessionSelectionReasons({
  sessions,
  primarySelectedRuntime,
  recoveryCheckpoint,
  status,
  matchingTradingLogsAvailable,
} = {}) {
  for (const session of sessions) {
    if (!session.include) {
      session.selectionReason = session.completionStatus === "identity-missing"
        ? "identity-unavailable"
        : "excluded-unsupported-environment"
      continue
    }
    if (!session.runtimeSessionId) {
      session.selectionReason = "unattributed-evidence-preserved"
      continue
    }
    if (session.runtimeSessionId === primarySelectedRuntime?.runtimeSessionId) {
      session.selectionReason = resolveSelectedRuntimeSessionReason(status)
      continue
    }
    if (session.runtimeSessionId === recoveryCheckpoint.runtimeSessionId) {
      session.selectionReason = "recovery-facts-owner-retained-independently"
    } else if (matchingTradingLogsAvailable) {
      session.selectionReason = "independent-evidence-not-selected"
    } else {
      session.selectionReason = "independent-evidence-no-primary-runtime-match"
    }
  }
}
