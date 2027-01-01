import { mkdir, writeFile, path } from "./shared.js"
import { isProcessIdAlive, readActiveHarvesterProcessOwner } from "./process-lock.js"

export function createActiveProcessSnapshotMarker({ session, streams, activeProcessOwner, recoveryCheckpoint } = {}) {
  const lockOwners = activeProcessOwner.lockOwners ?? [activeProcessOwner]
  return {
    formatVersion: 1,
    snapshotType: "active-harvester-process",
    runtimeSessionId: session.runtimeSessionId,
    recoveryFactsRuntimeSessionId: recoveryCheckpoint.runtimeSessionId,
    processId: activeProcessOwner.pid,
    hostname: activeProcessOwner.hostname,
    lockStartedAt: activeProcessOwner.startedAt,
    lockFiles: lockOwners.map((owner) => ({
      name: owner.lockName,
      namespace: owner.namespace,
      broker: owner.broker ?? null,
      fingerprint: owner.fingerprint,
      startedAt: owner.startedAt,
    })),
    processStartedAt: session.startedAt,
    capturedAt: new Date().toISOString(),
    recoveryDataCommitHash: recoveryCheckpoint.dataCommitHash,
    streams: {
      harvesterLog: streams?.harvesterLog?.status === "matched" && streams.harvesterLog.fileCount > 0,
      traceLog: streams?.traceLog?.status === "matched" && streams.traceLog.fileCount > 0,
    },
  }
}

export async function writeActiveProcessSnapshotMarker({ localArchive, logSelection, activeProcessOwner, recoveryCheckpoint } = {}) {
  const session = logSelection.sessions.find((candidate) =>
    candidate.runtimeSessionId === logSelection.primaryRuntimeSessionId && candidate.completionStatus === "active"
  )
  if (!session?.activeSnapshotPath) {
    throw new Error(`Cannot create an active snapshot marker without one uniquely matched active session for ${logSelection.primaryRuntimeSessionId}.`)
  }
  if (session.processId !== activeProcessOwner.pid || session.startedAt !== activeProcessOwner.startedAt) {
    throw new Error(`Active process lock provenance conflicts with primary runtime ${session.runtimeSessionId}.`)
  }
  const marker = createActiveProcessSnapshotMarker({
    session,
    streams: logSelection.evidenceIntegrity?.streams,
    activeProcessOwner,
    recoveryCheckpoint,
  })
  if (!marker.streams.harvesterLog || !marker.streams.traceLog) {
    throw new Error(`Cannot create an active snapshot marker without both runtime-matched log streams for ${session.runtimeSessionId}.`)
  }
  const markerPath = path.join(localArchive, session.activeSnapshotPath)
  await mkdir(path.dirname(markerPath), {
    recursive: true,
    mode: 0o700,
  })
  await writeFile(markerPath, `${JSON.stringify(marker, null, 2)}\n`, {
    encoding: "utf8",
    flag: "wx",
    mode: 0o600,
  })
}

export async function assertStoppedProcessSnapshotStillStopped({ processId, lockDirectory, isProcessAlive } = {}) {
  const activeProcessOwner = await readActiveHarvesterProcessOwner({
    lockDirectory,
    isProcessAlive,
  })
  if (activeProcessOwner || isProcessIdAlive({
    processId,
    isProcessAlive,
  })) {
    throw new Error(
      `Cannot publish stopped-process snapshot: PID ${processId} or another Harvester process is active during collection.`,
    )
  }
}

export async function writeStoppedProcessSnapshotMarker({
  localArchive,
  session,
  logSelection,
  recoveryCheckpoint,
  lockDirectory,
  isProcessAlive,
} = {}) {
  await assertStoppedProcessSnapshotStillStopped({
    processId: session.processId,
    lockDirectory,
    isProcessAlive,
  })
  const streams = logSelection.evidenceIntegrity?.streams
  const marker = {
    formatVersion: 1,
    status: "stopped-unconfirmed",
    snapshotType: "stopped-harvester-process",
    runtimeSessionId: session.runtimeSessionId,
    recoveryFactsRuntimeSessionId: recoveryCheckpoint.runtimeSessionId,
    processId: session.processId,
    processStartedAt: session.startedAt,
    processAliveAtCapture: false,
    activeProcessLockOwnerAtCapture: false,
    completionConfirmed: false,
    loggerFlushConfirmed: false,
    capturedAt: new Date().toISOString(),
    recoveryDataCommitHash: recoveryCheckpoint.dataCommitHash,
    streams: {
      harvesterLog: streams?.harvesterLog?.status === "matched" && streams.harvesterLog.fileCount > 0,
      traceLog: streams?.traceLog?.status === "matched" && streams.traceLog.fileCount > 0,
    },
    limitations: [
      "The process completion record is missing; its exit code and termination reason are unknown.",
      "The logger completion record is missing; a clean logger flush cannot be confirmed.",
      "Only byte-stable files observed after the process was no longer alive are included.",
    ],
  }
  if (!marker.streams.harvesterLog || !marker.streams.traceLog) {
    throw new Error(
      `Cannot create stopped-process snapshot marker without both runtime-matched log streams for ${session.runtimeSessionId}.`,
    )
  }
  const markerPath = path.join(localArchive, session.stoppedSnapshotPath)
  await mkdir(path.dirname(markerPath), {
    recursive: true,
    mode: 0o700,
  })
  await writeFile(markerPath, `${JSON.stringify(marker, null, 2)}\n`, {
    encoding: "utf8",
    flag: "wx",
    mode: 0o600,
  })
}

export function areActiveProcessLockOwnersUnchanged({ initialOwner, currentOwner } = {}) {
  if (
    currentOwner?.pid !== initialOwner?.pid
    || currentOwner?.hostname !== initialOwner?.hostname
  ) {
    return false
  }
  const initialLockOwners = initialOwner.lockOwners ?? [initialOwner]
  const currentLockOwners = currentOwner.lockOwners ?? [currentOwner]
  if (initialLockOwners.length !== currentLockOwners.length) {
    return false
  }
  const currentOwnersByName = new Map(currentLockOwners.map((owner) => [owner.lockName, owner]))
  return initialLockOwners.every((initialLockOwner) => {
    const currentLockOwner = currentOwnersByName.get(initialLockOwner.lockName)
    return currentLockOwner !== undefined
      && currentLockOwner.pid === initialLockOwner.pid
      && currentLockOwner.hostname === initialLockOwner.hostname
      && currentLockOwner.startedAt === initialLockOwner.startedAt
      && currentLockOwner.token === initialLockOwner.token
      && currentLockOwner.namespace === initialLockOwner.namespace
      && currentLockOwner.fingerprint === initialLockOwner.fingerprint
      && currentLockOwner.broker === initialLockOwner.broker
  })
}

export async function writeIncompleteActiveSnapshotMarker({
  localArchive,
  activeProcessOwner,
  logSelection,
  recoveryCheckpoint,
  reason,
} = {}) {
  const lockOwners = activeProcessOwner.lockOwners ?? [activeProcessOwner]
  const marker = {
    formatVersion: 1,
    status: "incomplete",
    snapshotType: "active-harvester-process",
    runtimeSessionId: logSelection.primaryRuntimeSessionId,
    recoveryFactsRuntimeSessionId: recoveryCheckpoint.runtimeSessionId,
    processId: activeProcessOwner.pid,
    hostname: activeProcessOwner.hostname,
    capturedAt: new Date().toISOString(),
    recoveryDataCommitHash: recoveryCheckpoint.dataCommitHash,
    reason,
    lockFiles: lockOwners.map((owner) => ({
      name: owner.lockName ?? "unknown",
      namespace: owner.namespace ?? "unknown",
      broker: owner.broker ?? null,
      fingerprint: owner.fingerprint ?? null,
      startedAt: owner.startedAt,
    })),
  }
  await writeFile(
    path.join(localArchive, "collection-incomplete.json"),
    `${JSON.stringify(marker, null, 2)}\n`,
    {
      encoding: "utf8",
      flag: "wx",
      mode: 0o600,
    },
  )
}

export async function assertActiveSnapshotOwnershipStable({
  localArchive,
  activeProcessOwner,
  lockDirectory,
  isProcessAlive,
  logSelection,
  recoveryCheckpoint,
} = {}) {
  let currentOwner
  let ownershipReadError
  try {
    currentOwner = await readActiveHarvesterProcessOwner({
      lockDirectory,
      isProcessAlive,
    })
  } catch (error) {
    ownershipReadError = error
  }
  const lockOwnershipUnchanged = !ownershipReadError && areActiveProcessLockOwnersUnchanged({
    initialOwner: activeProcessOwner,
    currentOwner,
  })
  const processStillAlive = isProcessIdAlive({
    processId: activeProcessOwner.pid,
    isProcessAlive,
  })
  if (lockOwnershipUnchanged && processStillAlive) {
    return
  }
  let reason = "process-lock-ownership-changed-during-collection"
  let failureMessage = "The active Harvester process lock ownership changed or became ambiguous during archive collection"
  if (!processStillAlive) {
    reason = "process-exited-during-collection"
    failureMessage = "The active Harvester process exited during archive collection"
  } else if (ownershipReadError) {
    reason = "process-lock-ownership-unverifiable-during-collection"
  }
  await writeIncompleteActiveSnapshotMarker({
    localArchive,
    activeProcessOwner,
    logSelection,
    recoveryCheckpoint,
    reason,
  })
  throw new Error(`${failureMessage} (PID ${activeProcessOwner.pid}); the snapshot is not publishable.`, {
    cause: ownershipReadError,
  })
}

export async function writeActiveRuntimeSnapshotMarker({
  localArchive,
  logSelection,
  activeProcessOwner,
  recoveryCheckpoint,
  lockDirectory,
  isProcessAlive,
} = {}) {
  if (activeProcessOwner.status !== "matched") {
    logSelection.warnings.push({
      code: "ACTIVE_SNAPSHOT_MARKER_OMITTED",
      message: "The active process lock evidence is conflicting or incomplete; logs are retained without an active-process snapshot marker.",
    })
    return
  }
  await assertActiveSnapshotOwnershipStable({
    localArchive,
    activeProcessOwner,
    lockDirectory,
    isProcessAlive,
    logSelection,
    recoveryCheckpoint,
  })
  const activeSessionMatches = logSelection.sessions.some((session) =>
    session.runtimeSessionId === logSelection.primaryRuntimeSessionId
      && session.completionStatus === "active"
  )
  if (!activeSessionMatches) {
    return
  }
  await writeActiveProcessSnapshotMarker({
    localArchive,
    logSelection,
    activeProcessOwner,
    recoveryCheckpoint,
  })
}

export async function writeStoppedRuntimeSnapshotMarker({
  localArchive,
  logSelection,
  recoveryCheckpoint,
  lockDirectory,
  isProcessAlive,
} = {}) {
  const stoppedSession = logSelection.sessions.find((session) =>
    session.runtimeSessionId === logSelection.primaryRuntimeSessionId
      && session.completionStatus === "stopped-unconfirmed"
  )
  if (!stoppedSession) {
    return
  }
  const requiredStreamsAvailable = ["harvesterLog", "traceLog"].every((streamName) => {
    const stream = logSelection.evidenceIntegrity?.streams?.[streamName]
    return stream?.status === "matched" && stream.fileCount > 0
  })
  if (!requiredStreamsAvailable) {
    stoppedSession.completionStatus = "incomplete"
    stoppedSession.stoppedSnapshotPath = null
    stoppedSession.missingFieldWarnings.push("REQUIRED_LOG_STREAMS_INCOMPLETE")
    logSelection.warnings.push({
      code: "STOPPED_SNAPSHOT_MARKER_OMITTED",
      sessionName: stoppedSession.sessionName,
      runtimeSessionId: stoppedSession.runtimeSessionId,
      message: "The stopped-process marker was omitted because the primary runtime is missing one or more required DEBUG/TRACE streams.",
    })
    return
  }
  await writeStoppedProcessSnapshotMarker({
    localArchive,
    session: stoppedSession,
    logSelection,
    recoveryCheckpoint,
    lockDirectory,
    isProcessAlive,
  })
}

export async function writeRuntimeSnapshotMarker({
  localArchive,
  logSelection,
  activeProcessOwner,
  recoveryCheckpoint,
  lockDirectory,
  isProcessAlive,
} = {}) {
  if (activeProcessOwner) {
    await writeActiveRuntimeSnapshotMarker({
      localArchive,
      logSelection,
      activeProcessOwner,
      recoveryCheckpoint,
      lockDirectory,
      isProcessAlive,
    })
    return
  }
  await writeStoppedRuntimeSnapshotMarker({
    localArchive,
    logSelection,
    recoveryCheckpoint,
    lockDirectory,
    isProcessAlive,
  })
}
