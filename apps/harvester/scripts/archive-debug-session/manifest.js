import { SOURCE_DIRECTORIES, EXCLUDED_ARCHIVE_PATHS, readFile, createReadStream, Writable, pipeline, createGunzip, path, createArchiveFileEntries, readRecoveryFactsCheckpoint, UUID_PATTERN } from "./shared.js"
import { createEvidenceIntegrityFailureMessage } from "./log-evidence.js"

export function resolveRecoveryProcessIdentity({ facts, runtimeSessionId } = {}) {
  const processStartFacts = facts.filter((fact) =>
    fact.factType === "PROCESS_STARTED" && fact.runtimeSessionId === runtimeSessionId
  )
  let processIdentity = null
  const warnings = []
  if (processStartFacts.length > 1) {
    warnings.push({
      code: "TRADING_RUNTIME_PROCESS_IDENTITY_AMBIGUOUS",
      message: "More than one PROCESS_STARTED fact is bound to the latest recovery-facts runtime.",
    })
  } else if (processStartFacts.length === 0) {
    warnings.push({
      code: "TRADING_RUNTIME_PROCESS_IDENTITY_MISSING",
      message: "No durable process identity is available for the latest recovery-facts runtime.",
    })
  } else {
    processIdentity = processStartFacts[0].data?.processIdentity ?? null
    if (processIdentity === null) {
      warnings.push({
        code: "TRADING_RUNTIME_PROCESS_IDENTITY_MISSING",
        message: "No durable process identity is available for the latest recovery-facts runtime.",
      })
    }
  }
  if (!processIdentity?.source?.commit) {
    warnings.push({
      code: "TRADING_RUNTIME_SOURCE_REVISION_MISSING",
      message: "The durable process-start evidence does not establish the source revision.",
    })
  }
  if (!processIdentity?.source?.workingTree || processIdentity.source.workingTree === "unknown") {
    warnings.push({
      code: "TRADING_RUNTIME_WORKTREE_STATE_MISSING",
      message: "The durable process-start evidence does not establish whether the source worktree was clean or dirty.",
    })
  }
  return {
    processIdentity,
    processIdentityWarnings: warnings,
  }
}

export async function readLatestRecoveryCheckpoint(recoveryFactsDirectory) {
  const { facts, latestFact, dataCommitHash } = await readRecoveryFactsCheckpoint({
    recoveryFactsDirectory,
  })
  const { processIdentity, processIdentityWarnings } = resolveRecoveryProcessIdentity({
    facts,
    runtimeSessionId: latestFact.runtimeSessionId,
  })
  const runtimeSessionIds = [...new Set(facts
    .map((fact) => fact.runtimeSessionId)
    .filter((runtimeSessionId) => UUID_PATTERN.test(runtimeSessionId ?? "")))].sort()
  const unattributedRecordSequences = facts
    .filter((fact) => !UUID_PATTERN.test(fact.runtimeSessionId ?? ""))
    .map((fact) => String(fact.sequence))
  return {
    dataCommitHash,
    runtimeSessionId: latestFact.runtimeSessionId,
    sequence: String(latestFact.sequence),
    recordCount: facts.length,
    latestTimestamp: latestFact.timestamp ?? latestFact.recordedAt ?? null,
    latestFactId: latestFact.factId ?? null,
    runtimeSessionIds,
    unattributedRecordSequences,
    processIdentity,
    processIdentityWarnings,
  }
}

export function createDuplicateArchiveArtifactGroups({ artifactProvenance } = {}) {
  const groups = new Map()
  for (const artifact of artifactProvenance) {
    const group = groups.get(artifact.sourceSha256) ?? {
      sourceSha256: artifact.sourceSha256,
      sourceSize: artifact.sourceSize,
      sourcePaths: [],
      archivePaths: [],
      archiveSha256s: [],
    }
    group.sourcePaths.push(artifact.sourcePath)
    group.archivePaths.push(artifact.archivePath)
    group.archiveSha256s.push(artifact.archiveSha256)
    groups.set(artifact.sourceSha256, group)
  }
  return [...groups.values()]
    .filter((group) => group.sourcePaths.length > 1)
    .map((group) => ({
      ...group,
      sourcePaths: group.sourcePaths.sort(),
      archivePaths: group.archivePaths.sort(),
      archiveSha256s: group.archiveSha256s.sort(),
    }))
}

export function createArchiveSessionManifestEntry({ session } = {}) {
  return {
    sessionName: session.sessionName,
    relativePath: session.relativePath,
    processIdentityPath: session.processIdentityPath,
    processCompletionPath: session.processCompletionPath,
    loggerCompletionPath: session.loggerCompletionPath,
    activeSnapshotPath: session.completionStatus === "active"
      ? `logs/sessions/${session.sessionName}/active-process-snapshot.json`
      : null,
    stoppedSnapshotPath: session.completionStatus === "stopped-unconfirmed"
      ? `logs/sessions/${session.sessionName}/stopped-process-snapshot.json`
      : null,
    completionRuntimeSessionId: session.completionRuntimeSessionId,
    loggerCompletionRuntimeSessionId: session.loggerCompletionRuntimeSessionId,
    logStreamsComplete: session.logStreamsComplete,
    loggerStreamsComplete: session.loggerStreamsComplete,
    loggerStreamsEndedAt: session.loggerStreamsEndedAt,
    application: session.application,
    formatVersion: session.formatVersion,
    environment: session.environment,
    runtimeSessionId: session.runtimeSessionId,
    processId: session.processId,
    startedAt: session.startedAt,
    endedAt: session.endedAt,
    sourceRevision: session.sourceRevision,
    workingTreeState: session.workingTreeState,
    completionStatus: session.completionStatus,
    loggerCompletionStatus: session.loggerCompletionStatus,
    processOutcome: session.processOutcome,
    selectionReason: session.selectionReason,
    missingFieldWarnings: session.missingFieldWarnings,
  }
}

export function createRuntimeSessionManifestEntry(session) {
  if (!session) {
    return null
  }
  return {
    runtimeSessionId: session.runtimeSessionId,
    environment: session.environment,
    processId: session.processId ?? null,
    startedAt: session.startedAt ?? null,
    sourceRevision: session.sourceRevision ?? null,
    workingTreeState: session.workingTreeState ?? "unknown",
    completionStatus: session.completionStatus,
    processOutcome: session.processOutcome?.status ?? "unknown",
    missingFieldWarnings: [...session.missingFieldWarnings],
  }
}

export function createTradingRuntimeManifestEntry({ primarySelectedRuntime } = {}) {
  if (!primarySelectedRuntime) {
    return {
      runtimeSessionId: null,
      processIdentity: null,
      processId: null,
      startedAt: null,
      sourceRevision: null,
      workingTreeState: "unknown",
      missingFieldWarnings: ["PRIMARY_RUNTIME_UNAVAILABLE"],
    }
  }
  return {
    runtimeSessionId: primarySelectedRuntime.runtimeSessionId,
    processIdentity: {
      application: "harvester",
      runtimeSessionId: primarySelectedRuntime.runtimeSessionId,
      processId: primarySelectedRuntime.processId ?? null,
      startedAt: primarySelectedRuntime.startedAt ?? null,
      source: {
        commit: primarySelectedRuntime.sourceRevision ?? null,
        workingTree: primarySelectedRuntime.workingTreeState ?? "unknown",
      },
    },
    processId: primarySelectedRuntime.processId ?? null,
    startedAt: primarySelectedRuntime.startedAt ?? null,
    sourceRevision: primarySelectedRuntime.sourceRevision ?? null,
    workingTreeState: primarySelectedRuntime.workingTreeState ?? "unknown",
    missingFieldWarnings: [...primarySelectedRuntime.missingFieldWarnings],
  }
}

export function createArchiveStreamEvidenceManifest(streams) {
  return Object.fromEntries(Object.entries(streams).map(([streamName, stream]) => [
    streamName,
    {
      status: stream.status,
      runtimeSessionId: stream.expectedRuntimeId,
      fileCount: stream.fileCount,
      totalBytes: stream.totalBytes,
      reason: stream.reason,
      files: stream.files.map((file) => ({
        sourcePath: file.sourcePath,
        archivePath: file.archivePath,
        runtimeSessionId: file.actualRuntimeId,
        sourceSize: file.sourceSize,
        sourceSha256: file.sourceSha256,
        archiveSha256: file.archiveSha256,
      })),
    },
  ]))
}

export function createArchiveStreamCorrelationEvidence({ streams, primaryRuntimeSessionId, unverifiableSessions } = {}) {
  const streamFiles = Object.values(streams).flatMap((stream) => [
    ...stream.files,
    ...(stream.independentFiles ?? []),
  ])
  const staleEvidence = []
  const unmatchedEvidence = unverifiableSessions.map((sessionPath) => ({
    evidenceType: "unattributed-session",
    sourcePath: sessionPath,
    runtimeSessionId: null,
  }))
  for (const file of streamFiles) {
    if (!file.actualRuntimeId || !primaryRuntimeSessionId) {
      unmatchedEvidence.push({
        evidenceType: "unmatched-log-stream",
        sourcePath: file.sourcePath,
        runtimeSessionId: file.actualRuntimeId ?? null,
      })
    } else if (file.actualRuntimeId !== primaryRuntimeSessionId) {
      staleEvidence.push({
        evidenceType: "log-stream",
        runtimeSessionId: file.actualRuntimeId,
        sourcePath: file.sourcePath,
        expectedRuntimeSessionId: primaryRuntimeSessionId,
      })
    }
  }
  return {
    staleEvidence,
    unmatchedEvidence,
  }
}

export function createRecoveryFactsCorrelationEvidence({
  recoveryFactsStatus,
  recoveryCheckpoint,
  primaryRuntime,
} = {}) {
  const staleEvidence = []
  const missingEvidence = []
  const unmatchedEvidence = []
  if (recoveryFactsStatus === "stale") {
    staleEvidence.push({
      evidenceType: "recovery-facts",
      runtimeSessionId: recoveryCheckpoint.runtimeSessionId,
      recordCount: recoveryCheckpoint.recordCount,
      latestTimestamp: recoveryCheckpoint.latestTimestamp,
    })
  }
  if (["stale", "missing", "unverifiable"].includes(recoveryFactsStatus)) {
    let reason = "recovery-facts-owner-unavailable"
    if (recoveryFactsStatus === "stale") {
      reason = "no-recovery-facts-for-primary-runtime"
    } else if (recoveryFactsStatus === "unverifiable") {
      reason = "recovery-facts-process-provenance-unverifiable"
    }
    missingEvidence.push({
      evidenceType: "recovery-facts",
      runtimeSessionId: primaryRuntime?.runtimeSessionId ?? null,
      reason,
    })
  }
  for (const sequence of recoveryCheckpoint.unattributedRecordSequences ?? []) {
    unmatchedEvidence.push({
      evidenceType: "recovery-fact-record",
      sequence,
      runtimeSessionId: null,
    })
  }
  return {
    staleEvidence,
    missingEvidence,
    unmatchedEvidence,
  }
}

export function createMissingArchiveStreamEvidence({ streams, primaryRuntimeSessionId } = {}) {
  return Object.entries(streams)
    .filter(([, stream]) => stream.status !== "matched")
    .map(([streamName, stream]) => ({
      evidenceType: "log-stream",
      streamName,
      runtimeSessionId: primaryRuntimeSessionId,
      reason: stream.reason ?? stream.status,
    }))
}

export function createArchiveCorrelationEvidenceLists({
  streams,
  recoveryFactsStatus,
  recoveryCheckpoint,
  primaryRuntime,
  primaryRuntimeSessionId,
  unverifiableSessions,
} = {}) {
  const streamEvidence = createArchiveStreamCorrelationEvidence({
    streams,
    primaryRuntimeSessionId,
    unverifiableSessions,
  })
  const recoveryEvidence = createRecoveryFactsCorrelationEvidence({
    recoveryFactsStatus,
    recoveryCheckpoint,
    primaryRuntime,
  })
  return {
    staleEvidence: [...streamEvidence.staleEvidence, ...recoveryEvidence.staleEvidence],
    missingEvidence: [
      ...recoveryEvidence.missingEvidence,
      ...createMissingArchiveStreamEvidence({
        streams,
        primaryRuntimeSessionId,
      }),
    ],
    unmatchedEvidence: [...streamEvidence.unmatchedEvidence, ...recoveryEvidence.unmatchedEvidence],
  }
}

export function createActiveProcessOwnerManifest(activeProcessOwner) {
  if (!activeProcessOwner) {
    return null
  }
  const owners = activeProcessOwner.owners ?? [activeProcessOwner]
  return {
    status: activeProcessOwner.status ?? "observed",
    owners: owners.map(({ pid, startedAt, hostname }) => ({
      pid,
      startedAt,
      hostname,
    })),
  }
}

export function createArchiveRuntimeCorrelationManifest({ logSelection, recoveryCheckpoint } = {}) {
  const primaryRuntime = logSelection.primarySelectedRuntime
  const recoveryFactsStatus = logSelection.runtimeCorrelationStatus
  const streams = createArchiveStreamEvidenceManifest(logSelection.evidenceIntegrity.streams)
  const evidenceLists = createArchiveCorrelationEvidenceLists({
    streams: logSelection.evidenceIntegrity.streams,
    recoveryFactsStatus,
    recoveryCheckpoint,
    primaryRuntime,
    primaryRuntimeSessionId: logSelection.primaryRuntimeSessionId,
    unverifiableSessions: logSelection.runtimeCorrelationUnverifiableSessions,
  })
  return {
    status: recoveryFactsStatus,
    actualLatestRuntime: createRuntimeSessionManifestEntry(logSelection.actualLatestRuntime),
    primarySelectedRuntime: createRuntimeSessionManifestEntry(primaryRuntime),
    recoveryFacts: {
      ownerRuntimeSessionId: recoveryCheckpoint.runtimeSessionId,
      recordCount: recoveryCheckpoint.recordCount,
      latestTimestamp: recoveryCheckpoint.latestTimestamp,
      latestFactId: recoveryCheckpoint.latestFactId,
      sequence: recoveryCheckpoint.sequence,
      dataCommitHash: recoveryCheckpoint.dataCommitHash,
      runtimeSessionIds: recoveryCheckpoint.runtimeSessionIds,
      unattributedRecordSequences: recoveryCheckpoint.unattributedRecordSequences,
      provenanceStatus: logSelection.recoveryProcessIdentityStatus,
      status: recoveryFactsStatus,
    },
    streams,
    ...evidenceLists,
    correlationConflicts: logSelection.runtimeCorrelationConflicts,
    activeProcessOwner: createActiveProcessOwnerManifest(logSelection.activeProcessOwner),
    sessionCompletion: {
      runtimeSessionId: (primaryRuntime ?? logSelection.actualLatestRuntime)?.runtimeSessionId ?? null,
      status: (primaryRuntime ?? logSelection.actualLatestRuntime)?.completionStatus ?? "missing",
      processOutcome: (primaryRuntime ?? logSelection.actualLatestRuntime)?.processOutcome?.status ?? "unknown",
    },
  }
}

export function resolveManifestRuntimeIdentityStatus(runtimeCorrelationStatus) {
  if (runtimeCorrelationStatus === "stale") {
    return "mismatched"
  }
  if (runtimeCorrelationStatus === "matched") {
    return "matched"
  }
  return runtimeCorrelationStatus
}

export function createArchiveManifestWarnings({ logSelection, matchingTradingLogsAvailable } = {}) {
  const warnings = [...logSelection.warnings]
  if (!matchingTradingLogsAvailable) {
    warnings.push({
      code: "ARCHIVE_STREAM_EVIDENCE_INCOMPLETE",
      message: createEvidenceIntegrityFailureMessage(logSelection.evidenceIntegrity),
    })
  }
  return warnings
}

export async function readArchiveManifestRecoveryMetadata(directory) {
  const recoveryCheckpoint = await readLatestRecoveryCheckpoint(path.join(directory, "recovery-facts"))
  const dataCommitHash = (await readFile(path.join(directory, "data_commit_hash"), "utf8")).trim()
  return {
    recoveryCheckpoint,
    dataCommitHash,
  }
}

export function createRuntimeIdentityManifest(status) {
  return {
    status,
    correlation: status === "matched"
      ? "same-runtime-session"
      : "independent-evidence-do-not-correlate",
  }
}

export async function createArchiveManifest({
  directory,
  createdAt,
  logSelection,
  artifactProvenance = [],
  onFileHashed,
} = {}) {
  const entries = await createArchiveFileEntries({
    directory,
    artifactProvenance,
    onFileHashed,
  })
  const {
    recoveryCheckpoint,
    dataCommitHash,
  } = await readArchiveManifestRecoveryMetadata(directory)
  const runtimeCorrelation = createArchiveRuntimeCorrelationManifest({
    logSelection,
    recoveryCheckpoint,
  })
  const runtimeIdentityStatus = resolveManifestRuntimeIdentityStatus(runtimeCorrelation.status)
  const { matchingTradingLogsAvailable } = logSelection
  const warnings = createArchiveManifestWarnings({
    logSelection,
    matchingTradingLogsAvailable,
  })
  return {
    formatVersion: 3,
    application: "harvester",
    runtimeTradingMode: logSelection.runtimeTradingMode ?? "unknown",
    snapshotType: "runtime-correlated-log-evidence",
    createdAt,
    includedDirectories: [...SOURCE_DIRECTORIES],
    excludedPaths: [...EXCLUDED_ARCHIVE_PATHS],
    logSelection: {
      cumulative: "excluded",
      sessions: "all eligible Harvester session directories, including log-only sessions without runtime identity, are preserved independently; primary runtime selected from validated process identity, PID, start time, source commit and trading mode; terminal, journal, DEBUG and TRACE streams retain per-runtime provenance; gzip-compressed",
      selectionReason: logSelection.selectionReason,
    },
    dataCommitHash,
    actualLatestRuntime: runtimeCorrelation.actualLatestRuntime,
    primarySelectedRuntime: runtimeCorrelation.primarySelectedRuntime,
    logRuntimeSessionId: logSelection.matchingTradingLogsAvailable ? logSelection.primaryRuntimeSessionId : null,
    recoveryRuntimeSessionId: recoveryCheckpoint.runtimeSessionId,
    recoveryFactsOwnerRuntimeSessionId: recoveryCheckpoint.runtimeSessionId,
    matchingTradingLogsAvailable,
    matchingSessionCandidates: logSelection.matchingSessionCandidates,
    runtimeIdentity: createRuntimeIdentityManifest(runtimeIdentityStatus),
    runtimeCorrelation,
    tradingRuntime: createTradingRuntimeManifestEntry({ primarySelectedRuntime: logSelection.primarySelectedRuntime }),
    sessionInventory: logSelection.sessions.map((session) => createArchiveSessionManifestEntry({ session })),
    warnings,
    duplicateArtifacts: createDuplicateArchiveArtifactGroups({ artifactProvenance }),
    evidenceIntegrity: logSelection.evidenceIntegrity,
    recoveryFactSequence: recoveryCheckpoint.sequence,
    files: entries,
  }
}

export async function assertReadableGzipFile({ filename } = {}) {
  const discardStream = new Writable({
    write(...writeArguments) {
      writeArguments.at(-1)()
    },
  })
  try {
    await pipeline(
      createReadStream(filename),
      createGunzip(),
      discardStream,
    )
  } catch (error) {
    throw new Error(`Compressed archive evidence is not readable gzip data: ${filename}`, {
      cause: error,
    })
  }
}


/**
 * Verify a debug archive manifest, including decompression of every gzip artifact.
 */
