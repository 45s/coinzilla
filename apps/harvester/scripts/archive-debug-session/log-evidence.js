import { LOG_STREAM_DEFINITIONS, lstat, mkdir, readdir, path } from "./shared.js"
import { copyCompressedTree } from "./file-copy.js"
import { findArchiveLogSessionSelection } from "./session-correlation.js"

export function resolveLogRotationIndex(filename) {
  const match = /\.log(?:\.(\d+))?(?:\.gz)?$/i.exec(filename)
  return match?.[1] ? Number(match[1]) : 0
}

export function compareStreamFiles(...files) {
  const [left, right] = files
  return right.rotationIndex - left.rotationIndex || left.sourcePath.localeCompare(right.sourcePath)
}

export function createSessionStreamFileInventory({ selection, artifactProvenance, streamDefinition } = {}) {
  const allFiles = artifactProvenance
    .filter((artifact) => {
      const filename = path.posix.basename(artifact.sourcePath).replace(/\.gz$/i, "")
      return streamDefinition.pattern.test(filename)
    })
    .map((artifact) => {
      const [,, sessionName] = artifact.sourcePath.split("/")
      const session = selection.sessions.find((candidate) => candidate.sessionName === sessionName)
      return {
        sourcePath: artifact.sourcePath,
        archivePath: artifact.archivePath,
        actualRuntimeId: session?.runtimeSessionId ?? null,
        sourceSize: artifact.sourceSize,
        archiveSize: artifact.archiveSize,
        sourceSha256: artifact.sourceSha256,
        archiveSha256: artifact.archiveSha256,
        compression: artifact.compression,
        rotationIndex: resolveLogRotationIndex(path.posix.basename(artifact.sourcePath)),
        result: artifact.sourceSize > 0 ? "collected" : "empty",
        reason: artifact.sourceSize > 0 ? null : "empty-log-file",
      }
    })
  allFiles.sort(compareStreamFiles)
  const expectedRuntimeId = selection.primaryRuntimeSessionId
  const matchingFiles = allFiles.filter((file) => file.actualRuntimeId === expectedRuntimeId)
  const mismatchedFiles = allFiles.filter((file) => file.actualRuntimeId !== expectedRuntimeId)
  const selectedFiles = matchingFiles.length > 0 ? matchingFiles : allFiles
  let status = "matched"
  let reason = null
  if (matchingFiles.length === 0) {
    status = mismatchedFiles.length > 0 ? "mismatched" : "missing"
    reason = mismatchedFiles.length > 0 ? "only-unrelated-runtime-files-discovered" : "no-stream-files-discovered"
  } else if (matchingFiles.some((file) => file.sourceSize === 0)) {
    status = "incomplete"
    reason = "one-or-more-stream-files-are-empty"
  } else if (selection.status !== "matched") {
    status = selection.status === "ambiguous" ? "unverifiable" : "incomplete"
    reason = "runtime-session-completion-or-ownership-not-proven"
  }
  let totalBytes = 0
  for (const file of matchingFiles) {
    totalBytes += file.sourceSize
  }
  return {
    status,
    expectedRuntimeId,
    runtimeSessionId: expectedRuntimeId,
    actualRuntimeIds: [...new Set(selectedFiles.map((file) => file.actualRuntimeId).filter(Boolean))].sort(),
    sourcePaths: selectedFiles.map((file) => file.sourcePath),
    searchedDirectories: selection.sessions.map((session) => session.relativePath),
    fileCount: matchingFiles.length,
    totalBytes,
    files: selectedFiles,
    independentFiles: matchingFiles.length > 0 ? mismatchedFiles : [],
    reason,
  }
}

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

export function resolveOverallEvidenceStatus({ selection, recoveryProcessIdentityStatus, unverifiableSessions, streams } = {}) {
  if (selection.status === "ambiguous" || selection.runtimeCorrelationStatus === "unverifiable") {
    return "unverifiable"
  }
  if (selection.status === "mismatched" || recoveryProcessIdentityStatus === "mismatched") {
    return "mismatched"
  }
  if (["missing", "unverifiable"].includes(recoveryProcessIdentityStatus)) {
    return "unverifiable"
  }
  if (selection.status === "matched") {
    return LOG_STREAM_DEFINITIONS
      .filter((streamDefinition) => streamDefinition.requiredForPublication)
      .every((streamDefinition) => streams[streamDefinition.key].status === "matched")
      ? "matched"
      : "incomplete"
  }
  if (selection.status === "incomplete") {
    return "incomplete"
  }
  if (selection.status === "missing" && unverifiableSessions.length > 0) {
    return "unverifiable"
  }
  return selection.status
}

export function createEvidenceIntegrity({ selection, artifactProvenance } = {}) {
  const streams = Object.fromEntries(LOG_STREAM_DEFINITIONS.map((streamDefinition) => [
    streamDefinition.key,
    createSessionStreamFileInventory({
      selection,
      artifactProvenance,
      streamDefinition,
    }),
  ]))
  const recoveryProcessIdentityStatus = resolveRecoveryProcessIdentityStatus(selection)
  const unverifiableSessions = selection.sessions
    .filter((session) => session.completionStatus === "identity-missing")
    .map((session) => session.relativePath)
  const status = resolveOverallEvidenceStatus({
    selection,
    recoveryProcessIdentityStatus,
    unverifiableSessions,
    streams,
  })
  const mismatches = Object.values(streams).flatMap((stream) =>
    [...stream.files, ...(stream.independentFiles ?? [])]
      .filter((file) => file.actualRuntimeId !== selection.primaryRuntimeSessionId)
      .map((file) => ({
        expectedRuntimeId: selection.primaryRuntimeSessionId,
        actualRuntimeId: file.actualRuntimeId,
        sourcePath: file.sourcePath,
        streamStatus: stream.status,
      })))
  return {
    status,
    validForPublication: status === "matched" && selection.runtimeCorrelationConflicts.length === 0,
    expectedRuntimeId: selection.primaryRuntimeSessionId,
    recoveryProcessIdentityStatus,
    unverifiableSessions,
    streams,
    mismatches,
  }
}

export function formatStreamCollectionFailure({ stream, integrity, streamKey } = {}) {
  const matchingFiles = stream.files.filter((file) => file.actualRuntimeId === integrity.expectedRuntimeId)
  const mismatchedFiles = [...stream.files, ...(stream.independentFiles ?? [])]
    .filter((file) => file.actualRuntimeId !== integrity.expectedRuntimeId)
  const discoveredRuntimeIds = [...new Set(mismatchedFiles.map((file) => file.actualRuntimeId).filter(Boolean))]
  const missing = stream.status === "missing" ? "missing stream; " : ""
  const sources = stream.files.map((file) => file.sourcePath).join(", ") || stream.searchedDirectories.join(", ") || "logs/sessions/"
  const label = stream.label ?? streamKey
  return `${label} COLLECTION FAILED: expected runtime=${integrity.expectedRuntimeId}; discovered runtime=${discoveredRuntimeIds.join(",") || "none"}; matching files=${matchingFiles.length}; mismatched files=${mismatchedFiles.length}; ${missing}looked at: ${sources}; reason=${stream.reason ?? stream.status}`
}

export function createEvidenceIntegrityFailureMessage(integrity) {
  const summary = `ARCHIVE EVIDENCE INTEGRITY INCOMPLETE: expected runtime=${integrity.expectedRuntimeId}; status=${integrity.status}; recovery process identity=${integrity.recoveryProcessIdentityStatus}; unverifiable session paths=${integrity.unverifiableSessions.join(", ") || "none"}.`
  const streamReports = LOG_STREAM_DEFINITIONS.map((definition) => formatStreamCollectionFailure({
    stream: integrity.streams[definition.key],
    integrity,
    streamKey: definition.key,
  }))
  return [summary, ...streamReports].join("\n")
}

export async function copyIdentifiedSessionEvidence({ sourceDirectory, destinationDirectory, selection, onFileCopied } = {}) {
  const artifactProvenance = []
  for (const session of selection.sessions.filter(({ include }) => include)) {
    await copyCompressedTree({
      sourceDirectory,
      destinationDirectory,
      relative: path.join("sessions", session.sessionName),
      onFileCopied: async (artifact) => {
        const sourcePath = `logs/${artifact.sourceRelativePath}`
        const archivePath = `logs/${artifact.relativePath}`
        artifactProvenance.push({
          sourcePath,
          archivePath,
          sourceSize: artifact.sourceSize,
          sourceSha256: artifact.sourceSha256,
          archiveSize: artifact.size,
          archiveSha256: artifact.archiveSha256,
          compression: artifact.compression,
        })
        await onFileCopied?.(artifact)
      },
    })

  }
  return artifactProvenance
}

export async function validateLogRootAndSelectSessions({ sourceDirectory, destinationDirectory, recoveryCheckpoint, activeProcessOwner, isProcessAlive, tradingMode } = {}) {
  await mkdir(destinationDirectory, {
    recursive: true,
    mode: 0o700,
  })
  const entries = await readdir(sourceDirectory, { withFileTypes: true })
  const unsupportedEntries = entries.filter((entry) => !["sessions", "cumulative"].includes(entry.name))
  if (unsupportedEntries.length > 0) {
    throw new Error("The logs root contains unsupported entries; refusing to archive unclassified log data.")
  }
  for (const entry of entries) {
    const entryPath = path.join(sourceDirectory, entry.name)
    const entryStats = await lstat(entryPath)
    if (entryStats.isSymbolicLink() || !entryStats.isDirectory()) {
      throw new Error(`Expected logs/${entry.name} to be a real directory.`)
    }
  }
  if (!entries.some((entry) => entry.name === "sessions")) {
    throw new Error("The logs/sessions directory is missing; refusing to archive without session evidence.")
  }
  return findArchiveLogSessionSelection({
    sessionsDirectory: path.join(sourceDirectory, "sessions"),
    recoveryCheckpoint,
    activeProcessOwner,
    isProcessAlive,
    tradingMode,
  })
}

export async function copySelectedLogs({ sourceDirectory, destinationDirectory, recoveryCheckpoint, activeProcessOwner, isProcessAlive, onFileCopied, tradingMode } = {}) {
  const selection = await validateLogRootAndSelectSessions({
    sourceDirectory,
    destinationDirectory,
    recoveryCheckpoint,
    activeProcessOwner,
    isProcessAlive,
    tradingMode,
  })
  const artifactProvenance = await copyIdentifiedSessionEvidence({
    sourceDirectory,
    destinationDirectory,
    selection,
    onFileCopied,
  })
  const selectionWithRuntime = {
    ...selection,
    recoveryRuntimeSessionId: recoveryCheckpoint.runtimeSessionId,
    recoveryProcessIdentity: recoveryCheckpoint.processIdentity,
    recoveryDataCommitHash: recoveryCheckpoint.dataCommitHash,
  }
  const evidenceIntegrity = createEvidenceIntegrity({
    selection: selectionWithRuntime,
    artifactProvenance,
  })
  const matchingStreamsAvailable = LOG_STREAM_DEFINITIONS
    .filter((streamDefinition) => streamDefinition.requiredForPublication)
    .every((streamDefinition) => evidenceIntegrity.streams[streamDefinition.key].status === "matched")
  const matchingTradingLogsAvailable = selectionWithRuntime.matchingTradingLogsAvailable
    && matchingStreamsAvailable
  return {
    ...selectionWithRuntime,
    matchingTradingLogsAvailable,
    logRuntimeSessionId: matchingTradingLogsAvailable
      ? selectionWithRuntime.primaryRuntimeSessionId
      : null,
    unmatchedRuntimeSessionId: matchingTradingLogsAvailable
      ? null
      : selectionWithRuntime.primaryRuntimeSessionId ?? selectionWithRuntime.recoveryRuntimeSessionId,
    evidenceIntegrity,
    artifactProvenance,
  }
}
