import { ACTIVE_PROCESS_LOCK_START_TOLERANCE_MS, readRegularJsonFile, UUID_PATTERN } from "./shared.js"
import { isProcessIdAlive } from "./process-lock.js"

export async function readOptionalSessionJson(filename) {
  try {
    return {
      value: await readRegularJsonFile(filename),
      error: null,
    }
  } catch (error) {
    return {
      value: null,
      error,
    }
  }
}

export function resolveProcessOutcome(completion) {
  if (completion?.signal) {
    return {
      status: "signaled",
      exitCode: Number.isSafeInteger(completion.exitCode) ? completion.exitCode : null,
      signal: completion.signal,
    }
  }
  if (Number.isSafeInteger(completion?.exitCode)) {
    return {
      status: completion.exitCode === 0 ? "success" : "failed",
      exitCode: completion.exitCode,
      signal: null,
    }
  }
  return {
    status: "unknown",
    exitCode: null,
    signal: null,
  }
}

export function createProcessIdentityMissingFieldWarnings({ identity, identityError } = {}) {
  const warnings = []
  if (!identity) {
    warnings.push(identityError?.code && identityError.code !== "ENOENT" ? "PROCESS_IDENTITY_INVALID" : "PROCESS_IDENTITY_MISSING")
    return warnings
  }
  if (!UUID_PATTERN.test(identity.runtimeSessionId ?? "")) {
    warnings.push("RUNTIME_SESSION_ID_MISSING")
  }
  if (!identity.startedAt) {
    warnings.push("START_TIMESTAMP_MISSING")
  }
  const sourceCommit = identity.source?.commit
  if (!sourceCommit || !/^[a-f0-9]{40,64}$/i.test(sourceCommit)) {
    warnings.push("SOURCE_REVISION_MISSING")
  }
  const workingTree = identity.source?.workingTree
  if (!["clean", "dirty"].includes(workingTree)) {
    warnings.push("WORKTREE_STATE_MISSING")
  }
  return warnings
}

export function createCompletionMissingFieldWarnings({ identity, completion, completionError } = {}) {
  const warnings = []
  if (!completion) {
    warnings.push(completionError?.code && completionError.code !== "ENOENT" ? "COMPLETION_RECORD_INVALID" : "COMPLETION_RECORD_MISSING")
    return warnings
  }
  if (identity?.runtimeSessionId && completion.runtimeSessionId !== identity.runtimeSessionId) {
    warnings.push("COMPLETION_RUNTIME_ID_MISMATCH")
  }
  if (completion.logStreamsComplete !== true) {
    warnings.push("LOG_STREAMS_INCOMPLETE")
  }
  return warnings
}

export function createLoggerCompletionMissingFieldWarnings({ identity, loggerCompletion, loggerCompletionError } = {}) {
  if (!loggerCompletion) {
    return [loggerCompletionError?.code && loggerCompletionError.code !== "ENOENT"
      ? "LOGGER_COMPLETION_RECORD_INVALID"
      : "LOGGER_COMPLETION_RECORD_MISSING"]
  }
  const warnings = []
  if (identity?.runtimeSessionId && loggerCompletion.runtimeSessionId !== identity.runtimeSessionId) {
    warnings.push("LOGGER_COMPLETION_RUNTIME_ID_MISMATCH")
  }
  if (
    loggerCompletion.logStreamsComplete !== true
    || loggerCompletion.streams?.harvesterLog !== true
    || loggerCompletion.streams?.traceLog !== true
  ) {
    warnings.push("LOGGER_STREAMS_INCOMPLETE")
  }
  return warnings
}

export function createArchiveSessionMissingFieldWarnings({
  identity,
  completion,
  loggerCompletion,
  identityError,
  completionError,
  loggerCompletionError,
} = {}) {
  return [
    ...createProcessIdentityMissingFieldWarnings({
      identity,
      identityError,
    }),
    ...createCompletionMissingFieldWarnings({
      identity,
      completion,
      completionError,
    }),
    ...createLoggerCompletionMissingFieldWarnings({
      identity,
      loggerCompletion,
      loggerCompletionError,
    }),
  ]
}

export function isHarvesterRuntimeSession({ identity } = {}) {
  return identity?.application === "harvester"
    && identity?.formatVersion === 1
    && ["testnet", "live"].includes(identity?.environment)
}

export function hasCompleteProcessCompletion({ identity, completion } = {}) {
  return completion?.runtimeSessionId === identity.runtimeSessionId
    && completion?.logStreamsComplete === true
}

export function hasCompleteLoggerCompletion({ identity, loggerCompletion } = {}) {
  return loggerCompletion?.runtimeSessionId === identity?.runtimeSessionId
    && loggerCompletion?.logStreamsComplete === true
    && loggerCompletion?.streams?.harvesterLog === true
    && loggerCompletion?.streams?.traceLog === true
}

export function isMatchingActiveProcessOwner({ identity, processId, activeProcessOwner } = {}) {
  if (
    !activeProcessOwner
    || activeProcessOwner.status !== "matched"
    || !Number.isSafeInteger(processId)
  ) {
    return false
  }
  const identityStartedAt = Date.parse(identity?.startedAt)
  const lockOwners = activeProcessOwner.lockOwners ?? [activeProcessOwner]
  return Number.isFinite(identityStartedAt) && lockOwners.length > 0 && lockOwners.every((owner) => {
    const lockStartedAt = Date.parse(owner.startedAt)
    return owner.pid === processId
      && Number.isFinite(lockStartedAt)
      && Math.abs(identityStartedAt - lockStartedAt) <= ACTIVE_PROCESS_LOCK_START_TOLERANCE_MS
  })
}

export function hasExactStoppedRuntimeIdentity({ identity, processId, recoveryCheckpoint } = {}) {
  const durableIdentity = recoveryCheckpoint?.processIdentity
  return identity?.runtimeSessionId === recoveryCheckpoint?.runtimeSessionId
    && processId === durableIdentity?.processId
    && identity?.startedAt === durableIdentity?.startedAt
    && Number.isSafeInteger(processId)
    && processId > 0
}

export function confirmsStoppedRuntimeProcess({ processId, activeProcessOwner, isProcessAlive } = {}) {
  return activeProcessOwner === null
    && typeof isProcessAlive === "function"
    && !isProcessIdAlive({
      processId,
      isProcessAlive,
    })
}

export function hasBothCompletionRecordsAbsent(missingFieldWarnings) {
  return missingFieldWarnings.includes("COMPLETION_RECORD_MISSING")
    && missingFieldWarnings.includes("LOGGER_COMPLETION_RECORD_MISSING")
}

export function isEligibleStoppedRuntimeSnapshot({
  identity,
  processId,
  activeProcessOwner,
  recoveryCheckpoint,
  missingFieldWarnings,
  isProcessAlive,
} = {}) {
  return hasExactStoppedRuntimeIdentity({
    identity,
    processId,
    recoveryCheckpoint,
  })
    && confirmsStoppedRuntimeProcess({
      processId,
      activeProcessOwner,
      isProcessAlive,
    })
    && hasBothCompletionRecordsAbsent(missingFieldWarnings)
}

export function resolveArchiveSessionCompletionStatus({
  identity,
  completion,
  loggerCompletion,
  isHarvesterSession,
  processId,
  activeProcessOwner,
  recoveryCheckpoint,
  missingFieldWarnings,
  isProcessAlive,
} = {}) {
  if (!identity) {
    return "identity-missing"
  }
  if (!isHarvesterSession) {
    return "unsupported-environment-or-invalid"
  }
  const hasCleanCompletion = hasCompleteProcessCompletion({
    identity,
    completion,
  }) && hasCompleteLoggerCompletion({
    identity,
    loggerCompletion,
  })
  if (hasCleanCompletion) {
    return "complete"
  }
  if (isMatchingActiveProcessOwner({
    identity,
    processId,
    activeProcessOwner,
  })) {
    return "active"
  }
  return isEligibleStoppedRuntimeSnapshot({
    identity,
    processId,
    activeProcessOwner,
    recoveryCheckpoint,
    missingFieldWarnings,
    isProcessAlive,
  }) ? "stopped-unconfirmed" : "incomplete"
}

export function resolveArchiveSessionLoggerCompletionStatus({
  identity,
  loggerCompletion,
  isHarvesterSession,
  processId,
  activeProcessOwner,
  completionStatus,
} = {}) {
  if (hasCompleteLoggerCompletion({
    identity,
    loggerCompletion,
  }) && isHarvesterSession) {
    return "complete"
  }
  if (completionStatus === "stopped-unconfirmed") {
    return "stopped-unconfirmed"
  }
  return isHarvesterSession && isMatchingActiveProcessOwner({
    identity,
    processId,
    activeProcessOwner,
  })
    ? "active"
    : "incomplete"
}

export function resolveArchiveSessionProcessId({ identity, recoveryCheckpoint } = {}) {
  if (identity?.processId !== undefined) {
    const { processId: sessionProcessId } = identity
    if (!Number.isSafeInteger(sessionProcessId) || sessionProcessId <= 0) {
      return null
    }
    return sessionProcessId
  }
  const durableIdentity = recoveryCheckpoint?.processIdentity
  if (!durableIdentity || !identity) {
    return null
  }
  if (durableIdentity.runtimeSessionId !== recoveryCheckpoint.runtimeSessionId) {
    return null
  }
  if (identity.runtimeSessionId !== recoveryCheckpoint.runtimeSessionId) {
    return null
  }
  if (durableIdentity.startedAt !== identity.startedAt) {
    return null
  }
  const { processId: durableProcessId } = durableIdentity
  if (!Number.isSafeInteger(durableProcessId) || durableProcessId <= 0) {
    return null
  }
  return durableProcessId
}

export function resolveArchiveSessionRuntimeSessionId(identity) {
  const runtimeSessionId = identity?.runtimeSessionId
  return UUID_PATTERN.test(runtimeSessionId ?? "") ? runtimeSessionId : null
}

export function resolveArchiveSessionStartTimestamp(identity) {
  return typeof identity?.startedAt === "string" ? identity.startedAt : null
}

export function resolveArchiveSessionEndTimestamp(completion) {
  return typeof completion?.endedAt === "string" ? completion.endedAt : null
}

export function hasCompleteLoggerStreams(loggerCompletion) {
  return loggerCompletion?.logStreamsComplete === true
    && loggerCompletion?.streams?.harvesterLog === true
    && loggerCompletion?.streams?.traceLog === true
}

export function createArchiveSessionLifecycleFields({ sessionName, identity, completion, loggerCompletion } = {}) {
  return {
    relativePath: `logs/sessions/${sessionName}`,
    processIdentityPath: `logs/sessions/${sessionName}/process-identity.json`,
    processCompletionPath: `logs/sessions/${sessionName}/process-completed.json`,
    loggerCompletionPath: `logs/sessions/${sessionName}/log-streams-completed.json`,
    completionRuntimeSessionId: completion?.runtimeSessionId ?? null,
    loggerCompletionRuntimeSessionId: loggerCompletion?.runtimeSessionId ?? null,
    logStreamsComplete: completion?.logStreamsComplete === true,
    loggerStreamsComplete: hasCompleteLoggerStreams(loggerCompletion),
    startedAt: resolveArchiveSessionStartTimestamp(identity),
    endedAt: resolveArchiveSessionEndTimestamp(completion),
    loggerStreamsEndedAt: loggerCompletion?.endedAt ?? null,
    processOutcome: resolveProcessOutcome(completion),
  }
}

export function createArchiveSessionSourceFields(identity) {
  return {
    sourceRevision: identity?.source?.commit ?? null,
    workingTreeState: identity?.source?.workingTree ?? "unknown",
  }
}

export function resolveArchiveSessionIdentityEnvironment({ identity, environment } = {}) {
  if (environment) {
    return environment
  }
  if (identity?.environment) {
    return identity.environment
  }
  return "unknown"
}

export function createArchiveSessionIdentityFields({ identity, processId, environment } = {}) {
  return {
    application: identity?.application ?? null,
    formatVersion: identity?.formatVersion ?? null,
    identityEnvironment: identity?.environment ?? null,
    environment: resolveArchiveSessionIdentityEnvironment({
      identity,
      environment,
    }),
    runtimeSessionId: resolveArchiveSessionRuntimeSessionId(identity),
    processId,
    ...createArchiveSessionSourceFields(identity),
  }
}

export function createArchiveSessionEvidenceRecord({
  sessionName,
  identity,
  environment,
  includeEvidence,
  completion,
  loggerCompletion,
  processId,
  missingFieldWarnings,
  isHarvesterSession,
  activeProcessOwner,
  recoveryCheckpoint,
  isProcessAlive,
} = {}) {
  const completionStatus = resolveArchiveSessionCompletionStatus({
    identity,
    completion,
    loggerCompletion,
    isHarvesterSession,
    processId,
    activeProcessOwner,
    recoveryCheckpoint,
    missingFieldWarnings,
    isProcessAlive,
  })
  const loggerCompletionStatus = resolveArchiveSessionLoggerCompletionStatus({
    identity,
    loggerCompletion,
    isHarvesterSession,
    processId,
    activeProcessOwner,
    completionStatus,
  })
  return {
    sessionName,
    activeSnapshotPath: completionStatus === "active"
      ? `logs/sessions/${sessionName}/active-process-snapshot.json`
      : null,
    stoppedSnapshotPath: completionStatus === "stopped-unconfirmed"
      ? `logs/sessions/${sessionName}/stopped-process-snapshot.json`
      : null,
    ...createArchiveSessionLifecycleFields({
      sessionName,
      identity,
      completion,
      loggerCompletion,
    }),
    ...createArchiveSessionIdentityFields({
      identity,
      processId,
      environment,
    }),
    completionStatus,
    loggerCompletionStatus,
    missingFieldWarnings,
    include: includeEvidence,
  }
}
