import { createHash, randomUUID } from "node:crypto"
import {
  lstat,
  link,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises"
import { spawn } from "node:child_process"
import { createReadStream, createWriteStream } from "node:fs"
import { Readable, Writable } from "node:stream"
import { pipeline } from "node:stream/promises"
import { createGzip, createGunzip } from "node:zlib"
import path from "node:path"
import os from "node:os"
import { fileURLToPath } from "node:url"
import { captureBuildMetadata } from "@coinzilla/utils"
import packageMetadata from "../package.json" with { type: "json" }
import { resolveOperationalStateDirectory } from "../src/infrastructure/operational-state/resolve-directory.js"
import { isHarvesterProcessAlive } from "../src/infrastructure/process-lock/acquire-harvester-process-lock.js"

const PACKAGE_DIRECTORY = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const SOURCE_DIRECTORIES = Object.freeze(["logs", "recovery-facts"])
const EXCLUDED_ARCHIVE_PATHS = Object.freeze(["data/** (all databases and backups)", "logs/cumulative/**"])
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export function validateArchiveRemote(remote) {
  if (typeof remote !== "string" || remote.trim() !== remote || remote.length === 0) {
    throw new TypeError("HARVESTER_ARCHIVE_REMOTE must be a non-empty GitHub repository URL.")
  }
  const supportedRemote = /^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:\.git)?\/?$/
  if (!supportedRemote.test(remote)) {
    throw new TypeError("HARVESTER_ARCHIVE_REMOTE must be an HTTPS GitHub repository URL.")
  }
  return remote
}

const runGitDefault = (...parameters) => {
  const [args, { cwd } = {}] = parameters
  return new Promise((...callbacks) => {
    const [resolve, reject] = callbacks
    const child = spawn("git", args, {
      cwd,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    })
    let stdout = ""
    let stderr = ""
    const streamProgress = args[0] === "clone" || args[0] === "push"

    child.stdout.setEncoding("utf8")
    child.stdout.on("data", (chunk) => {
      stdout += chunk
    })
    child.stderr.setEncoding("utf8")
    child.stderr.on("data", (chunk) => {
      if (streamProgress) {
        process.stderr.write(chunk)
      } else {
        stderr += chunk
      }
    })
    child.on("error", reject)
    child.on("close", (code) => {
      if (code === 0) {
        resolve(stdout.trim())
        return
      }
      reject(new Error(
        `git ${args[0]} failed with exit code ${code}: ${stderr.trim()}`,
      ))
    })
  })
}

const formatBytes = (bytes) => {
  if (bytes < 1024) {
    return `${bytes} B`
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`
  }
  if (bytes < 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  }
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
}

const reportProgress = (...parameters) => {
  const [onProgress, message] = parameters
  onProgress?.(message)
}

const getTreeSize = async (directory) => {
  const files = await listRegularFiles({ directory })
  let totalBytes = 0
  for (const relativePath of files) {
    totalBytes += (await stat(path.join(directory, relativePath))).size
  }
  return {
    files,
    totalBytes,
  }
}

export function createHarvesterArchiveDirectoryName({ createdAt, archiveId } = {}) {
  if (
    typeof createdAt !== "string"
    || Number.isNaN(Date.parse(createdAt))
    || new Date(createdAt).toISOString() !== createdAt
  ) {
    throw new TypeError("Archive creation time must be a valid UTC ISO timestamp.")
  }
  if (!UUID_PATTERN.test(archiveId ?? "")) {
    throw new TypeError("Archive ID must be a valid UUID.")
  }
  const timestamp = createdAt.replace(/\.\d{3}Z$/, "Z").replaceAll(":", "-")
  return `${timestamp}_${archiveId.slice(0, 8)}_debug`
}

async function assertRealDirectory(directory) {
  const directoryStats = await lstat(directory)
  if (directoryStats.isSymbolicLink() || !directoryStats.isDirectory()) {
    throw new Error(`Expected a real directory, not a symbolic link: ${directory}`)
  }
}

async function sha256FileRange({ filename, size } = {}) {
  const hash = createHash("sha256")
  if (size > 0) {
    for await (const chunk of createReadStream(filename, {
        start: 0,
        end: size - 1,
      })) {
      hash.update(chunk)
    }
  }
  return hash.digest("hex")
}

export async function copyFileRange({ sourcePath, destinationPath, size, compressed = false } = {}) {
  if (size === 0) {
    if (compressed) {
      await pipeline(Readable.from([]), createGzip({ level: 6 }), createWriteStream(destinationPath, {
        flags: "wx",
        mode: 0o600,
      }))
    } else {
      await writeFile(destinationPath, "", {
        encoding: "utf8",
        flag: "wx",
        mode: 0o600,
      })
    }
    return
  }
  // Read only the prefix observed before copying so a live append-only writer can continue safely.
  const source = createReadStream(sourcePath, {
    start: 0,
    end: size - 1,
  })
  if (compressed) {
    await pipeline(source, createGzip({ level: 6 }), createWriteStream(destinationPath, {
      flags: "wx",
      mode: 0o600,
    }))
    return
  }
  await pipeline(source, createWriteStream(destinationPath, {
      flags: "wx",
      mode: 0o600,
    }))
}

async function copyStableFile({ sourcePath, destinationPath } = {}) {
  const before = await lstat(sourcePath)
  if (before.isSymbolicLink() || !before.isFile()) {
    throw new Error(`Refusing to snapshot a non-regular file: ${sourcePath}`)
  }
  const sourceSha256Before = await sha256FileRange({
      filename: sourcePath,
      size: before.size,
    })
  const temporaryPath = `${destinationPath}.${randomUUID()}.tmp`
  try {
    await copyFileRange({
      sourcePath,
      destinationPath: temporaryPath,
      size: before.size,
    })
    const after = await lstat(sourcePath)
    const sourceSha256After = await sha256FileRange({
      filename: sourcePath,
      size: before.size,
    })
    const copiedSha256 = await sha256File(temporaryPath)
    if (
      after.isSymbolicLink()
      || !after.isFile()
      || before.dev !== after.dev
      || before.ino !== after.ino
      || after.size < before.size
      || sourceSha256Before !== sourceSha256After
      || sourceSha256Before !== copiedSha256
    ) {
      throw new Error(`Source file was replaced, truncated, or modified before the snapshot boundary: ${sourcePath}`)
    }
    const copied = await lstat(temporaryPath)
    if (copied.size !== before.size) {
      throw new Error(`Snapshot copy size changed while collecting: ${sourcePath}`)
    }
    await rename(temporaryPath, destinationPath)
    return before.size
  } catch (error) {
    await rm(temporaryPath, { force: true })
    throw error
  }
}

export async function copyRegularTree({
  sourceDirectory,
  destinationDirectory,
  relative = "",
  onFileCopied,
} = {}) {
  const source = relative ? path.join(sourceDirectory, relative) : sourceDirectory
  const destination = relative ? path.join(destinationDirectory, relative) : destinationDirectory
  await mkdir(destination, {
    recursive: true,
    mode: 0o700,
  })
  const entries = await readdir(source, { withFileTypes: true })
  for (const entry of entries) {
    const sourcePath = path.join(source, entry.name)
    const destinationPath = path.join(destination, entry.name)
    const sourceStats = await lstat(sourcePath)
    if (sourceStats.isSymbolicLink()) {
      throw new Error(`Refusing to archive a symbolic link: ${sourcePath}`)
    }
    if (sourceStats.isDirectory()) {
      await mkdir(destinationPath, {
        recursive: false,
        mode: 0o700,
      })
      await copyRegularTree({
        sourceDirectory,
        destinationDirectory,
        relative: path.join(relative, entry.name),
        onFileCopied,
      })
    } else if (sourceStats.isFile()) {
      const copiedSize = await copyStableFile({
        sourcePath,
        destinationPath,
      })
      await onFileCopied?.({
        relativePath: path.join(relative, entry.name).split(path.sep).join("/"),
        size: copiedSize,
      })
    } else {
      throw new Error(`Refusing to archive a non-regular session entry: ${sourcePath}`)
    }
  }
}

async function writeCompressedTemporaryFile({ sourcePath, temporaryPath, sourceAlreadyCompressed, sourceSize } = {}) {
  if (sourceAlreadyCompressed) {
    await copyFileRange({
      sourcePath,
      destinationPath: temporaryPath,
      size: sourceSize,
    })
    return
  }
  await copyFileRange({
    sourcePath,
    destinationPath: temporaryPath,
    size: sourceSize,
    compressed: true,
  })
}

export async function assertSourceFileStable({ sourcePath, sourceBefore, sourceSha256Before } = {}) {
  const sourceAfter = await lstat(sourcePath)
  const sourceSha256After = await sha256FileRange({
    filename: sourcePath,
    size: sourceBefore.size,
  })
  const sourceChanged = sourceSha256Before !== sourceSha256After
    || sourceAfter.isSymbolicLink()
    || !sourceAfter.isFile()
    || sourceBefore.dev !== sourceAfter.dev
    || sourceBefore.ino !== sourceAfter.ino
    || sourceAfter.size < sourceBefore.size
  if (sourceChanged) {
    throw new Error(`Source file was replaced, truncated, or modified before the snapshot boundary: ${sourcePath}`)
  }
  return sourceSha256After
}

async function copyCompressedFile({ sourcePath, destinationPath, childRelative, onFileCopied } = {}) {
  const sourceBefore = await lstat(sourcePath)
  if (sourceBefore.isSymbolicLink() || !sourceBefore.isFile()) {
    throw new Error(`Refusing to compress a non-regular source file: ${sourcePath}`)
  }
  const sourceSha256Before = await sha256FileRange({
    filename: sourcePath,
    size: sourceBefore.size,
  })
  const sourceAlreadyCompressed = /\.gz$/i.test(childRelative)
  const compressedRelative = sourceAlreadyCompressed ? childRelative : `${childRelative}.gz`
  const temporaryPath = `${destinationPath}.${randomUUID()}.tmp`
  let sourceSha256After
  try {
    await writeCompressedTemporaryFile({
      sourcePath,
      temporaryPath,
      sourceAlreadyCompressed,
      sourceSize: sourceBefore.size,
    })
    sourceSha256After = await assertSourceFileStable({
      sourcePath,
      sourceBefore,
      sourceSha256Before,
    })
    try {
      // Publish the completed temporary file without ever replacing an existing archive path.
      // Two source names can normalize to the same .gz destination (for example,
      // harvester.log and harvester.log.gz); that is an evidence collision, not an overwrite.
      await link(temporaryPath, destinationPath)
    } catch (error) {
      if (error?.code === "EEXIST") {
        throw new Error(`Archive path collision: multiple source files map to ${destinationPath}.`, {
          cause: error,
        })
      }
      throw error
    }
    await rm(temporaryPath, { force: true })
  } catch (error) {
    await rm(temporaryPath, { force: true })
    throw error
  }
  const archiveStats = await stat(destinationPath)
  await onFileCopied?.({
    relativePath: compressedRelative.split(path.sep).join("/"),
    sourceRelativePath: childRelative.split(path.sep).join("/"),
    sourceSize: sourceBefore.size,
    sourceSha256: sourceSha256After,
    size: archiveStats.size,
    archiveSha256: await sha256File(destinationPath),
    compression: sourceAlreadyCompressed ? "source-gzip-preserved" : "gzip-created",
  })
}

async function copyCompressedTree({
  sourceDirectory,
  destinationDirectory,
  relative = "",
  onFileCopied,
} = {}) {
  const source = relative ? path.join(sourceDirectory, relative) : sourceDirectory
  const destination = relative ? path.join(destinationDirectory, relative) : destinationDirectory
  await mkdir(destination, {
    recursive: true,
    mode: 0o700,
  })
  const entries = await readdir(source, { withFileTypes: true })
  for (const entry of entries) {
    const childRelative = relative ? path.join(relative, entry.name) : entry.name
    const sourcePath = path.join(sourceDirectory, childRelative)
    const sourceStats = await lstat(sourcePath)
    if (sourceStats.isSymbolicLink()) {
      throw new Error(`Refusing to archive a symbolic link: ${sourcePath}`)
    }
    if (sourceStats.isDirectory()) {
      await copyCompressedTree({
        sourceDirectory,
        destinationDirectory,
        relative: childRelative,
        onFileCopied,
      })
    } else if (sourceStats.isFile()) {
      await copyCompressedFile({
        sourcePath,
        destinationPath: path.join(destinationDirectory, /\.gz$/i.test(childRelative) ? childRelative : `${childRelative}.gz`),
        childRelative,
        onFileCopied,
      })
    } else {
      throw new Error(`Refusing to archive a non-regular session entry: ${sourcePath}`)
    }
  }
}

async function readRegularJsonFile(filename) {
  const fileStats = await lstat(filename)
  if (fileStats.isSymbolicLink() || !fileStats.isFile()) {
    return null
  }
  return JSON.parse(await readFile(filename, "utf8"))
}

async function readOptionalSessionJson(filename) {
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

function resolveProcessOutcome(completion) {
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

function createProcessIdentityMissingFieldWarnings({ identity, identityError } = {}) {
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

function createCompletionMissingFieldWarnings({ identity, completion, completionError } = {}) {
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

function createLoggerCompletionMissingFieldWarnings({ identity, loggerCompletion, loggerCompletionError } = {}) {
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

function createArchiveSessionMissingFieldWarnings({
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

function isHarvesterRuntimeSession({ identity } = {}) {
  return identity?.application === "harvester"
    && identity?.formatVersion === 1
    && ["testnet", "live"].includes(identity?.environment)
}

function hasCompleteProcessCompletion({ identity, completion } = {}) {
  return completion?.runtimeSessionId === identity.runtimeSessionId
    && completion?.logStreamsComplete === true
}

function hasCompleteLoggerCompletion({ identity, loggerCompletion } = {}) {
  return loggerCompletion?.runtimeSessionId === identity?.runtimeSessionId
    && loggerCompletion?.logStreamsComplete === true
    && loggerCompletion?.streams?.harvesterLog === true
    && loggerCompletion?.streams?.traceLog === true
}

const ACTIVE_PROCESS_LOCK_START_TOLERANCE_MS = 30_000

function resolveActiveProcessId({ identity, processId, recoveryCheckpoint } = {}) {
  const durableIdentity = recoveryCheckpoint?.processIdentity
  const durableIdentityMatchesSession = identity?.runtimeSessionId === recoveryCheckpoint?.runtimeSessionId
    && durableIdentity?.runtimeSessionId === recoveryCheckpoint?.runtimeSessionId
    && identity?.startedAt === durableIdentity?.startedAt
  if (
    processId !== durableIdentity?.processId
    && durableIdentityMatchesSession
    && Number.isSafeInteger(durableIdentity?.processId)
    && durableIdentity.processId > 0
  ) {
    return durableIdentity.processId
  }
  return processId
}

function isMatchingActiveProcessOwner({ identity, processId, activeProcessOwner, recoveryCheckpoint } = {}) {
  if (
    !activeProcessOwner
    || activeProcessOwner.status !== "matched"
    || !Number.isSafeInteger(processId)
  ) {
    return false
  }
  const expectedProcessId = resolveActiveProcessId({ identity, processId, recoveryCheckpoint })
  const identityStartedAt = Date.parse(identity?.startedAt)
  const lockOwners = activeProcessOwner.lockOwners ?? [activeProcessOwner]
  return Number.isFinite(identityStartedAt) && lockOwners.length > 0 && lockOwners.every((owner) => {
    const lockStartedAt = Date.parse(owner.startedAt)
    return owner.pid === expectedProcessId
      && Number.isFinite(lockStartedAt)
      && Math.abs(identityStartedAt - lockStartedAt) <= ACTIVE_PROCESS_LOCK_START_TOLERANCE_MS
  })
}

function hasExactStoppedRuntimeIdentity({ identity, processId, recoveryCheckpoint } = {}) {
  const durableIdentity = recoveryCheckpoint?.processIdentity
  return identity?.runtimeSessionId === recoveryCheckpoint?.runtimeSessionId
    && processId === durableIdentity?.processId
    && identity?.startedAt === durableIdentity?.startedAt
    && Number.isSafeInteger(processId)
    && processId > 0
}

function confirmsStoppedRuntimeProcess({ processId, activeProcessOwner, isProcessAlive } = {}) {
  return activeProcessOwner === null
    && typeof isProcessAlive === "function"
    && !isProcessAlive(processId)
}

function hasBothCompletionRecordsAbsent(missingFieldWarnings) {
  return missingFieldWarnings.includes("COMPLETION_RECORD_MISSING")
    && missingFieldWarnings.includes("LOGGER_COMPLETION_RECORD_MISSING")
}

function isEligibleStoppedRuntimeSnapshot({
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
function resolveArchiveSessionCompletionStatus({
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
    recoveryCheckpoint,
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
function resolveArchiveSessionLoggerCompletionStatus({
  identity,
  loggerCompletion,
  isHarvesterSession,
  processId,
  activeProcessOwner,
  recoveryCheckpoint,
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
    recoveryCheckpoint,
  })
    ? "active"
    : "incomplete"
}

function resolveArchiveSessionProcessId({ identity, recoveryCheckpoint } = {}) {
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

function resolveArchiveSessionRuntimeSessionId(identity) {
  const runtimeSessionId = identity?.runtimeSessionId
  return UUID_PATTERN.test(runtimeSessionId ?? "") ? runtimeSessionId : null
}

function resolveArchiveSessionStartTimestamp(identity) {
  return typeof identity?.startedAt === "string" ? identity.startedAt : null
}

function resolveArchiveSessionEndTimestamp(completion) {
  return typeof completion?.endedAt === "string" ? completion.endedAt : null
}

function hasCompleteLoggerStreams(loggerCompletion) {
  return loggerCompletion?.logStreamsComplete === true
    && loggerCompletion?.streams?.harvesterLog === true
    && loggerCompletion?.streams?.traceLog === true
}

function createArchiveSessionLifecycleFields({ sessionName, identity, completion, loggerCompletion } = {}) {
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

function createArchiveSessionSourceFields(identity) {
  return {
    sourceRevision: identity?.source?.commit ?? null,
    workingTreeState: identity?.source?.workingTree ?? "unknown",
  }
}

function resolveArchiveSessionIdentityEnvironment({ identity, environment } = {}) {
  if (environment) {
    return environment
  }
  if (identity?.environment) {
    return identity.environment
  }
  return "unknown"
}

function createArchiveSessionIdentityFields({ identity, processId, environment } = {}) {
  return {
    application: identity?.application ?? null,
    formatVersion: identity?.formatVersion ?? null,
    identityEnvironment: identity?.environment ?? null,
    environment: resolveArchiveSessionIdentityEnvironment({ identity, environment }),
    runtimeSessionId: resolveArchiveSessionRuntimeSessionId(identity),
    processId,
    ...createArchiveSessionSourceFields(identity),
  }
}

function createArchiveSessionEvidenceRecord({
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
    recoveryCheckpoint,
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

function hasSupportedSessionEvidenceFiles(entries) {
  return entries.some((entry) =>
    /^(terminal|harvester|trace)\.log(?:\.\d+)*(?:\.gz)?$/i.test(entry)
    || /\.jsonl(?:\.gz)?$/i.test(entry)
    || /^(process-identity|process-completed|logger-flush-completed|log-streams-completed)\.json$/i.test(entry)
  )
}

function resolveArchiveSessionEnvironment({ identity, sessionName } = {}) {
  if (identity) {
    const identityEnvironment = String(identity.environment ?? "").toLowerCase()
    return ["live", "testnet"].includes(identityEnvironment) ? identityEnvironment : "unknown"
  }
  const directoryEnvironment = String(sessionName ?? "").match(/(?:^|[_-])(live|testnet)$/i)
  return directoryEnvironment?.[1]?.toLowerCase() ?? "unknown"
}

async function readArchiveSessionEvidence({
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


async function readArchiveSessionInventory({ sessionsDirectory, recoveryCheckpoint, activeProcessOwner, isProcessAlive } = {}) {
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


function isValidArchiveRuntimeSession(session) {
  return session.include
    && session.application === "harvester"
    && session.formatVersion === 1
    && ["testnet", "live"].includes(String(session.identityEnvironment ?? "").toLowerCase())
    && UUID_PATTERN.test(session.runtimeSessionId ?? "")
    && Number.isFinite(Date.parse(session.startedAt ?? ""))
    && /^[a-f0-9]{40,64}$/i.test(session.sourceRevision ?? "")
    && ["testnet", "live"].includes(String(session.environment ?? "").toLowerCase())
}

function selectLatestRuntimeCandidate({ candidates, role, conflicts } = {}) {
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

function collectRuntimeIdentityConflicts(identitySessions) {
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

function normalizeArchiveTradingMode(tradingMode) {
  const normalized = String(tradingMode ?? "").toLowerCase()
  return ["testnet", "live"].includes(normalized) ? normalized : null
}

function resolveArchiveRuntimeSelection({ sessions, tradingMode } = {}) {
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

function findMatchingArchiveSessions({ sessions, primarySelectedRuntime, fallbackRuntimeSessionId } = {}) {
  const candidateRuntimeSessionId = primarySelectedRuntime?.runtimeSessionId ?? fallbackRuntimeSessionId
  if (!candidateRuntimeSessionId) {
    return []
  }
  return sessions.filter((session) =>
    session.include && session.runtimeSessionId === candidateRuntimeSessionId
  )
}

function resolveArchiveLogSelectionStatus({ sessions, matchingRuntimeSessions, actualLatestRuntime } = {}) {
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

function resolveArchiveLogSelectionReason({ status } = {}) {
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

function resolveSelectedRuntimeSessionReason(status) {
  if (status === "matched") {
    return "validated-primary-runtime-match"
  }
  if (status === "ambiguous") {
    return "ambiguous-primary-runtime-candidate"
  }
  return "primary-runtime-session-incomplete"
}

function assignArchiveSessionSelectionReasons({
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

function createRuntimeCorrelationWarnings({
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

function createSessionEvidenceWarnings({ sessions, primarySelectedRuntime, status } = {}) {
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

function createArchiveLogSelectionWarnings({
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

function resolveRuntimeCorrelationStatus({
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

function createArchiveLogSelectionCorrelation({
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

function createArchiveLogSelectionResult({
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
  const warnings = createArchiveLogSelectionWarnings({
    sessions,
    recoveryCheckpoint,
    primarySelectedRuntime: runtimeSelection.primarySelectedRuntime,
    runtimeCorrelationStatus: correlation.runtimeCorrelationStatus,
    runtimeCorrelationConflicts: correlation.conflicts,
    status,
  })
  if (activeProcessOwner?.status === "unverified") {
    warnings.push({
      code: "ACTIVE_PROCESS_LOCK_NAMESPACE_INCOMPLETE",
      owners: activeProcessOwner.owners,
      message: "The active process lock namespace pair is incomplete; process ownership is unverified.",
    })
  }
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

async function findArchiveLogSessionSelection({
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

const LOG_STREAM_DEFINITIONS = Object.freeze([
  {
    key: "terminalLog",
    label: "TERMINAL LOG",
    pattern: /^terminal\.log(?:\.\d+)*$/i,
    requiredForPublication: false,
  },
  {
    key: "journal",
    label: "JOURNAL",
    pattern: /\.jsonl$/i,
    requiredForPublication: false,
  },
  {
    key: "harvesterLog",
    label: "HARVESTER LOG",
    pattern: /^harvester\.log(?:\.\d+)*$/i,
    requiredForPublication: true,
  },
  {
    key: "traceLog",
    label: "TRACE LOG",
    pattern: /^trace\.log(?:\.\d+)*$/i,
    requiredForPublication: true,
  },
])

function resolveLogRotationIndex(filename) {
  const match = /\.log(?:\.(\d+))?(?:\.gz)?$/i.exec(filename)
  return match?.[1] ? Number(match[1]) : 0
}

function compareStreamFiles(...files) {
  const [left, right] = files
  return right.rotationIndex - left.rotationIndex || left.sourcePath.localeCompare(right.sourcePath)
}

function createSessionStreamFileInventory({ selection, artifactProvenance, streamDefinition } = {}) {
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

function resolveRecoveryProcessIdentityStatus(selection) {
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

function resolveOverallEvidenceStatus({ selection, recoveryProcessIdentityStatus, unverifiableSessions, streams } = {}) {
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

function createEvidenceIntegrity({ selection, artifactProvenance } = {}) {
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

function formatStreamCollectionFailure({ stream, integrity, streamKey } = {}) {
  const matchingFiles = stream.files.filter((file) => file.actualRuntimeId === integrity.expectedRuntimeId)
  const mismatchedFiles = [...stream.files, ...(stream.independentFiles ?? [])]
    .filter((file) => file.actualRuntimeId !== integrity.expectedRuntimeId)
  const discoveredRuntimeIds = [...new Set(mismatchedFiles.map((file) => file.actualRuntimeId).filter(Boolean))]
  const missing = stream.status === "missing" ? "missing stream; " : ""
  const sources = stream.files.map((file) => file.sourcePath).join(", ") || stream.searchedDirectories.join(", ") || "logs/sessions/"
  const label = stream.label ?? streamKey
  return `${label} COLLECTION FAILED: expected runtime=${integrity.expectedRuntimeId}; discovered runtime=${discoveredRuntimeIds.join(",") || "none"}; matching files=${matchingFiles.length}; mismatched files=${mismatchedFiles.length}; ${missing}looked at: ${sources}; reason=${stream.reason ?? stream.status}`
}

function createEvidenceIntegrityFailureMessage(integrity) {
  const summary = `ARCHIVE EVIDENCE INTEGRITY INCOMPLETE: expected runtime=${integrity.expectedRuntimeId}; status=${integrity.status}; recovery process identity=${integrity.recoveryProcessIdentityStatus}; unverifiable session paths=${integrity.unverifiableSessions.join(", ") || "none"}.`
  const streamReports = LOG_STREAM_DEFINITIONS.map((definition) => formatStreamCollectionFailure({
    stream: integrity.streams[definition.key],
    integrity,
    streamKey: definition.key,
  }))
  return [summary, ...streamReports].join("\n")
}

async function copyIdentifiedSessionEvidence({ sourceDirectory, destinationDirectory, selection, onFileCopied } = {}) {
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

async function validateLogRootAndSelectSessions({ sourceDirectory, destinationDirectory, recoveryCheckpoint, activeProcessOwner, isProcessAlive, tradingMode } = {}) {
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

async function copySelectedLogs({ sourceDirectory, destinationDirectory, recoveryCheckpoint, activeProcessOwner, isProcessAlive, onFileCopied, tradingMode } = {}) {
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

export async function listRegularFiles({ directory, relative = "" } = {}) {
  const current = relative ? path.join(directory, relative) : directory
  const entries = await readdir(current, { withFileTypes: true })
  const files = []
  for (const entry of entries) {
    const childRelative = relative ? path.join(relative, entry.name) : entry.name
    const filename = path.join(directory, childRelative)
    const fileStats = await lstat(filename)
    if (fileStats.isSymbolicLink()) {
      throw new Error(`Archive contains a symbolic link: ${filename}`)
    }
    if (fileStats.isDirectory()) {
      files.push(...await listRegularFiles({
        directory,
        relative: childRelative,
      }))
    } else if (fileStats.isFile()) {
      files.push(childRelative.split(path.sep).join("/"))
    } else {
      throw new Error(`Archive contains a non-regular file: ${filename}`)
    }
  }
  return files.sort()
}

async function sha256File(filename) {
  const hash = createHash("sha256")
  for await (const chunk of createReadStream(filename)) {
    hash.update(chunk)
  }
  return hash.digest("hex")
}

async function readRecoveryFactLines({ recoveryFactsDirectory } = {}) {
  const manifestContent = await readFile(path.join(recoveryFactsDirectory, "manifest.jsonl"), "utf8")
  const factsContent = await readFile(path.join(recoveryFactsDirectory, "facts.jsonl"), "utf8")
  const manifestLines = manifestContent.split("\n").filter((line) => line.length > 0)
  const factLines = factsContent.split("\n").filter((line) => line.length > 0)
  if (manifestLines.length === 0 || factLines.length === 0) {
    throw new Error("Recovery-facts manifest and facts ledger must both contain committed records.")
  }
  return {
    manifestLines,
    factLines,
  }
}

function parseRecoveryFactLines({ manifestLines, factLines } = {}) {
  try {
    return {
      latestManifest: JSON.parse(manifestLines.at(-1)),
      facts: factLines.map((line) => JSON.parse(line)),
    }
  } catch (error) {
    throw new Error("A recovery-facts manifest/fact record is not valid JSON.", { cause: error })
  }
}

function validateRecoveryFactsCheckpoint({ manifestLines, factLines, latestManifest, latestFact } = {}) {
  const dataCommitHash = latestManifest.lastCommittedDigest
  const isValidDigest = typeof dataCommitHash === "string" && /^[a-f0-9]{64}$/i.test(dataCommitHash)
  const manifestMatches = latestFact.digest === dataCommitHash &&
    String(latestManifest.sequence) === String(latestFact.sequence) &&
    manifestLines.length === factLines.length &&
    Number(latestManifest.recordCount) === factLines.length
  if (!isValidDigest || !manifestMatches || !UUID_PATTERN.test(latestFact.runtimeSessionId ?? "")) {
    throw new Error("The latest recovery-facts manifest does not match the final committed fact record.")
  }
  return dataCommitHash
}

function resolveRecoveryProcessIdentity({ facts, runtimeSessionId } = {}) {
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

async function readLatestRecoveryCheckpoint(recoveryFactsDirectory) {
  const { manifestLines, factLines } = await readRecoveryFactLines({ recoveryFactsDirectory })
  const { latestManifest, facts } = parseRecoveryFactLines({
    manifestLines,
    factLines,
  })
  const latestFact = facts.at(-1)
  const dataCommitHash = validateRecoveryFactsCheckpoint({
    manifestLines,
    factLines,
    latestManifest,
    latestFact,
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


async function createArchiveFileEntries({
  directory,
  files,
  artifactProvenance,
  totalBytes,
  onFileHashed,
} = {}) {
  const provenanceByArchivePath = new Map(artifactProvenance.map((artifact) => [artifact.archivePath, artifact]))
  const entries = []
  let completedBytes = 0
  for (const relativePath of files) {
    const filename = path.join(directory, relativePath)
    const fileStats = await stat(filename)
    const provenance = provenanceByArchivePath.get(relativePath)
    entries.push({
      path: relativePath,
      size: fileStats.size,
      sha256: await sha256File(filename),
      ...(provenance ? { sourcePath: provenance.sourcePath } : {}),
    })
    completedBytes += fileStats.size
    await onFileHashed?.({
      relativePath,
      completedFiles: entries.length,
      totalFiles: files.length,
      completedBytes,
      totalBytes,
    })
  }
  return entries
}

function createDuplicateArchiveArtifactGroups({ artifactProvenance } = {}) {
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

function createArchiveSessionManifestEntry({ session } = {}) {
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

function createRuntimeSessionManifestEntry(session) {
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

function createTradingRuntimeManifestEntry({ primarySelectedRuntime } = {}) {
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

function createArchiveStreamEvidenceManifest(streams) {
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

function createArchiveStreamCorrelationEvidence({ streams, primaryRuntimeSessionId, unverifiableSessions } = {}) {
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

function createRecoveryFactsCorrelationEvidence({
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

function createMissingArchiveStreamEvidence({ streams, primaryRuntimeSessionId } = {}) {
  return Object.entries(streams)
    .filter(([, stream]) => stream.status !== "matched")
    .map(([streamName, stream]) => ({
      evidenceType: "log-stream",
      streamName,
      runtimeSessionId: primaryRuntimeSessionId,
      reason: stream.reason ?? stream.status,
    }))
}

function createArchiveCorrelationEvidenceLists({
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

function createActiveProcessOwnerManifest(activeProcessOwner) {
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

function createArchiveRuntimeCorrelationManifest({ logSelection, recoveryCheckpoint } = {}) {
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

function resolveManifestRuntimeIdentityStatus(runtimeCorrelationStatus) {
  if (runtimeCorrelationStatus === "stale") {
    return "mismatched"
  }
  if (runtimeCorrelationStatus === "matched") {
    return "matched"
  }
  return runtimeCorrelationStatus
}

async function createArchiveManifestFileEntries({ directory, artifactProvenance, onFileHashed } = {}) {
  const files = await listRegularFiles({ directory })
  const { totalBytes } = await getTreeSize(directory)
  return createArchiveFileEntries({
    directory,
    files,
    artifactProvenance,
    totalBytes,
    onFileHashed,
  })
}

function createArchiveManifestWarnings({ logSelection, matchingTradingLogsAvailable } = {}) {
  const warnings = [...logSelection.warnings]
  if (!matchingTradingLogsAvailable) {
    warnings.push({
      code: "ARCHIVE_STREAM_EVIDENCE_INCOMPLETE",
      message: createEvidenceIntegrityFailureMessage(logSelection.evidenceIntegrity),
    })
  }
  return warnings
}

async function readArchiveManifestRecoveryMetadata(directory) {
  const recoveryCheckpoint = await readLatestRecoveryCheckpoint(path.join(directory, "recovery-facts"))
  const dataCommitHash = (await readFile(path.join(directory, "data_commit_hash"), "utf8")).trim()
  return {
    recoveryCheckpoint,
    dataCommitHash,
  }
}

function createRuntimeIdentityManifest(status) {
  return {
    status,
    correlation: status === "matched"
      ? "same-runtime-session"
      : "independent-evidence-do-not-correlate",
  }
}

async function createArchiveManifest({
  directory,
  createdAt,
  logSelection,
  artifactProvenance = [],
  onFileHashed,
} = {}) {
  const entries = await createArchiveManifestFileEntries({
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

async function assertReadableGzipFile({ filename } = {}) {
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

export async function verifyArchive({ directory, manifest } = {}) {
  const expectedPaths = manifest.files.map((entry) => entry.path).sort()
  const actualPaths = (await listRegularFiles({ directory }))
    .filter((filename) => filename !== "manifest.json")
  if (JSON.stringify(expectedPaths) !== JSON.stringify(actualPaths)) {
    throw new Error("Archive file inventory does not match its manifest.")
  }
  for (const entry of manifest.files) {
    const filename = path.join(directory, entry.path)
    const fileStats = await stat(filename)
    if (fileStats.size !== entry.size || await sha256File(filename) !== entry.sha256) {
      throw new Error(`Archive checksum or size verification failed: ${entry.path}`)
    }
    if (/\.gz$/i.test(entry.path)) {
      await assertReadableGzipFile({ filename })
    }
  }
}

async function createRemoteArchiveDirectory({ checkout, archiveName } = {}) {
  const remoteDirectory = path.join(checkout, "archives", archiveName)
  try {
    await mkdir(remoteDirectory, {
      recursive: false,
      mode: 0o700,
    })
    return {
      directory: remoteDirectory,
      alreadyExists: false,
    }
  } catch (error) {
    if (error.code !== "EEXIST") {
      throw error
    }
    const existingStats = await lstat(remoteDirectory)
    if (existingStats.isSymbolicLink() || !existingStats.isDirectory()) {
      throw new Error(`Remote archive destination is not a regular directory: archives/${archiveName}`, {
        cause: error,
      })
    }
    return {
      directory: remoteDirectory,
      alreadyExists: true,
    }
  }
}

async function verifyRemoteArchiveFiles({ directory, archiveName, localFiles, checkout, runGit } = {}) {
  for (const relativePath of localFiles) {
    const localBlob = await runGit(["hash-object", path.join(directory, relativePath)])
    const remotePath = `HEAD:archives/${archiveName}/${relativePath.split(path.sep).join("/")}`
    const remoteBlob = await runGit(["rev-parse", remotePath], { cwd: checkout })
    if (localBlob !== remoteBlob) {
      throw new Error(`Remote archive content verification failed: ${relativePath}`)
    }
  }
}

async function verifyExistingArchive({
  directory,
  archiveName,
  remote,
  runGit,
  checkout,
  onProgress,
} = {}) {
  const localFiles = await listRegularFiles({ directory })
  const remoteFilesOutput = await runGit(
    ["ls-tree", "-r", "--name-only", "HEAD", "--", `archives/${archiveName}`],
    { cwd: checkout },
  )
  const remotePrefix = `archives/${archiveName}/`
  const remoteFiles = remoteFilesOutput
    ? remoteFilesOutput.split("\n").map((filename) => filename.slice(remotePrefix.length)).sort()
    : []
  if (JSON.stringify(localFiles) !== JSON.stringify(remoteFiles)) {
    throw new Error("Remote archive already exists with a different file inventory; refusing to overwrite.")
  }
  await verifyRemoteArchiveFiles({
    directory,
    archiveName,
    localFiles,
    checkout,
    runGit,
  })
  const existingCommit = await runGit(["rev-parse", "HEAD"], { cwd: checkout })
  const remoteHead = await runGit(["ls-remote", "--heads", remote, "refs/heads/main"])
  if (remoteHead.split(/\s+/)[0] !== existingCommit) {
    throw new Error("The archive exists in the cloned remote history, but remote main advanced during verification.")
  }
  reportProgress(onProgress, "Publishing: existing archive verified; no upload needed.")
  return {
    commit: existingCommit,
    fileCount: localFiles.length,
    alreadyPublished: true,
  }
}

async function publishNewArchive({
  directory,
  archiveName,
  remote,
  runGit,
  checkout,
  remoteArchiveDirectory,
  onProgress,
} = {}) {
  await copyRegularTree({
    sourceDirectory: directory,
    destinationDirectory: remoteArchiveDirectory,
  })
  reportProgress(onProgress, "Publishing: copied archive into checkout; staging files...")
  await runGit(["add", "--", `archives/${archiveName}`], { cwd: checkout })
  await runGit([
    "-c", "user.name=Coinzilla Harvester",
    "-c", "user.email=harvester-archive@users.noreply.github.com",
    "commit", "-m", `chore(archive): add Harvester debug session ${archiveName}`,
  ], { cwd: checkout })
  const localCommit = await runGit(["rev-parse", "HEAD"], { cwd: checkout })
  reportProgress(onProgress, "Publishing: pushing to GitHub (Git transfer progress follows)...")
  await runGit(["push", "--progress", "origin", "main"], { cwd: checkout })
  reportProgress(onProgress, "Publishing: push finished; verifying remote commit and file contents...")
  const remoteHead = await runGit(["ls-remote", "--heads", remote, "refs/heads/main"])
  if (remoteHead.split(/\s+/)[0] !== localCommit) {
    throw new Error("The archive push completed but remote main does not point to the published commit.")
  }
  const localFiles = await listRegularFiles({ directory })
  await verifyRemoteArchiveFiles({
    directory,
    archiveName,
    localFiles,
    checkout,
    runGit,
  })
  return {
    commit: localCommit,
    fileCount: localFiles.length,
    alreadyPublished: false,
  }
}

export async function publishArchive({
  directory,
  archiveName,
  remote,
  runGit = runGitDefault,
  createTemporaryDirectory = (prefix) => mkdtemp(path.join(os.tmpdir(), prefix)),
  removeTemporaryDirectory = (filename) => rm(filename, {
    recursive: true,
    force: true,
  }),
  onProgress,
} = {}) {
  const temporaryRoot = await createTemporaryDirectory(".archive-push-")
  const checkout = path.join(temporaryRoot, "checkout")
  try {
    reportProgress(onProgress, "Publishing: cloning the private archive repository...")
    await runGit(["clone", "--progress", "--branch", "main", "--single-branch", remote, checkout])
    reportProgress(onProgress, "Publishing: repository cloned; preparing archive files...")
    await mkdir(path.join(checkout, "archives"), {
      recursive: true,
      mode: 0o700,
    })
    const remoteDirectory = await createRemoteArchiveDirectory({
      checkout,
      archiveName,
    })
    if (remoteDirectory.alreadyExists) {
      return await verifyExistingArchive({
        directory,
        archiveName,
        remote,
        runGit,
        checkout,
        onProgress,
      })
    }
    return await publishNewArchive({
      directory,
      archiveName,
      remote,
      runGit,
      checkout,
      remoteArchiveDirectory: remoteDirectory.directory,
      onProgress,
    })
  } finally {
    await removeTemporaryDirectory(temporaryRoot)
  }
}

function isPathWithin({ parent, candidate }) {
  const relative = path.relative(parent, candidate)
  return relative === ""
    || (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative))
}

function assertPathsDoNotOverlap({ firstPath, secondPath }) {
  const first = path.resolve(firstPath)
  const second = path.resolve(secondPath)
  if (
    isPathWithin({
      parent: first,
      candidate: second,
    })
    || isPathWithin({
      parent: second,
      candidate: first,
    })
  ) {
    throw new Error(`Archive source directories must not overlap: ${first} and ${second}`)
  }
}

function resolveArchiveSourcePaths({ packageDirectory, env } = {}) {
  const recoveryFactsDirectory = resolveOperationalStateDirectory({ env })
  if (path.basename(recoveryFactsDirectory) !== "recovery-facts") {
    throw new Error("Operational State Store archive path must end in recovery-facts.")
  }
  const logsDirectory = path.join(packageDirectory, "logs")
  const archiveOutputDirectory = path.join(packageDirectory, "archive-output")
  for (const protectedDirectory of [logsDirectory, archiveOutputDirectory]) {
    assertPathsDoNotOverlap({
      firstPath: recoveryFactsDirectory,
      secondPath: protectedDirectory,
    })
  }
  return [
    {
      directoryName: "logs",
      sourceDirectory: logsDirectory,
    },
    {
      directoryName: "recovery-facts",
      sourceDirectory: recoveryFactsDirectory,
    },
  ]
}

async function readHarvesterProcessLockEntries({ lockDirectory } = {}) {
  try {
    return await readdir(lockDirectory, { withFileTypes: true })
  } catch (error) {
    if (error?.code === "ENOENT") {
      return []
    }
    throw error
  }
}

async function readHarvesterProcessLockOwner({ filename, hostname } = {}) {
  const stats = await lstat(filename)
  if (stats.isSymbolicLink() || !stats.isFile()) {
    throw new Error(`Cannot snapshot Harvester: invalid lock file ${filename}.`)
  }
  let owner
  try {
    owner = JSON.parse(await readFile(filename, "utf8"))
  } catch (error) {
    throw new Error(`Cannot snapshot Harvester: unreadable lock metadata ${filename}.`, { cause: error })
  }
  const validOwner = Number.isSafeInteger(owner?.pid)
    && owner.pid > 0
    && typeof owner.hostname === "string"
    && typeof owner.startedAt === "string"
    && typeof owner.token === "string"
    && owner.token.trim().length > 0
  if (!validOwner) {
    throw new Error(`Cannot snapshot Harvester: invalid lock metadata ${filename}.`)
  }
  if (owner.hostname.toLowerCase() !== hostname.toLowerCase()) {
    throw new Error(`Cannot snapshot Harvester: lock belongs to another host (${owner.hostname}).`)
  }
  return owner
}

function resolveHarvesterProcessLockNamespace(lockName) {
  const applicationLock = /^\.harvester-trading-([a-f0-9]{64})\.lock$/i.exec(lockName)
  if (applicationLock) {
    return {
      namespace: "application",
      fingerprint: applicationLock[1].toLowerCase(),
    }
  }
  const hostLock = /^\.([a-z0-9-]+)-harvester-trading-([a-f0-9]{64})\.lock$/i.exec(lockName)
  if (hostLock) {
    return {
      namespace: "host",
      broker: hostLock[1].toLowerCase(),
      fingerprint: hostLock[2].toLowerCase(),
    }
  }
  return null
}


async function readActiveProcessLockEntry({ entry, lockDirectory, hostname, isProcessAlive } = {}) {
  const filename = path.join(lockDirectory, entry.name)
  const owner = await readHarvesterProcessLockOwner({ filename, hostname })
  if (!isProcessAlive(owner.pid)) {
    return null
  }
  const lockNamespace = resolveHarvesterProcessLockNamespace(entry.name)
  if (!lockNamespace) {
    throw new Error(`Cannot snapshot Harvester: unsupported active process lock namespace ${entry.name}.`)
  }
  return {
    ...lockNamespace,
    lockName: entry.name,
    pid: owner.pid,
    hostname: owner.hostname,
    startedAt: owner.startedAt,
    token: owner.token,
  }
}

function groupActiveProcessLockOwners(owners) {
  const groups = new Map()
  for (const owner of owners) {
    const key = `${owner.pid}:${owner.fingerprint ?? "unknown"}`
    const group = groups.get(key) ?? []
    group.push(owner)
    groups.set(key, group)
  }
  return [...groups.values()].map((group) => {
    const [owner] = group
    const namespaces = new Set(group.map((entry) => entry.namespace))
    return {
      ...owner,
      completePair: namespaces.has("host")
        && namespaces.has("application")
        && group.length === 2,
    }
  })
}

function createActiveProcessOwnerSummary(owners) {
  if (owners.length === 0) {
    return null
  }
  const groupedOwners = groupActiveProcessLockOwners(owners)
  let status = "unverified"
  if (groupedOwners.length > 1) {
    status = "conflict"
  } else if (groupedOwners[0].completePair) {
    status = "matched"
  }
  return {
    ...groupedOwners[0],
    status,
    owners: groupedOwners,
    lockOwners: owners,
  }
}

async function readActiveHarvesterProcessOwner({ lockDirectory, hostname = os.hostname(), isProcessAlive = isHarvesterProcessAlive } = {}) {
  const entries = await readHarvesterProcessLockEntries({ lockDirectory })
  const owners = []
  const lockEntries = entries
    .filter((candidate) => candidate.name.endsWith(".lock"))
    .sort((left, right) => left.name.localeCompare(right.name))
  for (const entry of lockEntries) {
    const owner = await readActiveProcessLockEntry({
      entry,
      lockDirectory,
      hostname,
      isProcessAlive,
    })
    if (owner) {
      owners.push(owner)
    }
  }
  return createActiveProcessOwnerSummary(owners)
}

function createActiveProcessSnapshotMarker({ session, streams, activeProcessOwner, recoveryCheckpoint } = {}) {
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


async function writeActiveProcessSnapshotMarker({ localArchive, logSelection, activeProcessOwner, recoveryCheckpoint } = {}) {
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
async function assertStoppedProcessSnapshotStillStopped({ processId, lockDirectory, isProcessAlive } = {}) {
  const activeProcessOwner = await readActiveHarvesterProcessOwner({
    lockDirectory,
    isProcessAlive,
  })
  if (activeProcessOwner || isProcessAlive(processId)) {
    throw new Error(
      `Cannot publish stopped-process snapshot: PID ${processId} or another Harvester process is active during collection.`,
    )
  }
}

async function writeStoppedProcessSnapshotMarker({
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

function areActiveProcessLockOwnersUnchanged({ initialOwner, currentOwner } = {}) {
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


async function writeIncompleteActiveSnapshotMarker({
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


async function assertActiveSnapshotOwnershipStable({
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
  const processStillAlive = isProcessAlive(activeProcessOwner.pid)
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

async function writeActiveRuntimeSnapshotMarker({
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

async function writeStoppedRuntimeSnapshotMarker({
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

async function writeRuntimeSnapshotMarker({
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

async function copyArchiveEvidence({
  sourcePaths, packageDirectory, localArchive, activeProcessOwner,
  lockDirectory, isProcessAlive, onProgress, tradingMode,
} = {}) {
  const recoverySource = sourcePaths.find((source) => source.directoryName === "recovery-facts")
  const recoverySize = await getTreeSize(recoverySource.sourceDirectory)
  let retainedFiles = 0
  let copiedBytes = 0
  const onFileCopied = ({ size }) => {
    retainedFiles += 1
    copiedBytes += size
    reportProgress(onProgress, `  retained/copied ${retainedFiles} files — ${formatBytes(copiedBytes)}`)
  }

  reportProgress(onProgress, `Snapshotting committed recovery-facts/ (${recoverySize.files.length} files, ${formatBytes(recoverySize.totalBytes)})...`)
  await copyRegularTree({
    sourceDirectory: recoverySource.sourceDirectory,
    destinationDirectory: path.join(localArchive, "recovery-facts"),
    onFileCopied,
  })
  const recoveryCheckpoint = await readLatestRecoveryCheckpoint(path.join(localArchive, "recovery-facts"))

  reportProgress(onProgress, "Archive: matching Harvester process sessions to the archived committed recovery runtime; cumulative logs are excluded...")
  const logSelection = await copySelectedLogs({
    sourceDirectory: path.join(packageDirectory, "logs"),
    destinationDirectory: path.join(localArchive, "logs"),
    recoveryCheckpoint,
    activeProcessOwner,
    isProcessAlive,
    onFileCopied,
    tradingMode,
  })
  if (!logSelection.matchingTradingLogsAvailable) {
    reportProgress(
      onProgress,
      `WARNING: matchingTradingLogsAvailable=false for recovery runtime ${logSelection.unmatchedRuntimeSessionId}; unrelated sessions are retained only as independent evidence.`,
    )
  }
  if (logSelection.sessions.some((session) => session.completionStatus === "stopped-unconfirmed")) {
    reportProgress(
      onProgress,
      "WARNING: matching runtime logs are preserved, but process exit reason and logger flush are unconfirmed; the archive marks this as stopped-unconfirmed evidence.",
    )
  }
  await writeRuntimeSnapshotMarker({
    localArchive,
    logSelection,
    activeProcessOwner,
    recoveryCheckpoint,
    lockDirectory,
    isProcessAlive,
  })
  reportProgress(onProgress, `Evidence snapshot complete: ${retainedFiles} files, ${formatBytes(copiedBytes)} retained/copied.`)
  return logSelection
}

async function writeAndVerifyLocalArchive({
  localArchive,
  createdAt,
  logSelection,
  onProgress,
} = {}) {
  const recoveryCheckpoint = await readLatestRecoveryCheckpoint(path.join(localArchive, "recovery-facts"))
  await writeFile(
    path.join(localArchive, "data_commit_hash"),
    `${recoveryCheckpoint.dataCommitHash}\n`,
    {
      encoding: "utf8",
      flag: "wx",
      mode: 0o600,
    },
  )
  const copiedFiles = await listRegularFiles({ directory: localArchive })
  if (copiedFiles.length === 0) {
    throw new Error("The recovery-facts directory contains no regular files to archive.")
  }
  reportProgress(onProgress, `Hashing ${copiedFiles.length + 1} archive files for manifest...`)
  const manifest = await createArchiveManifest({
    directory: localArchive,
    createdAt,
    logSelection,
    artifactProvenance: logSelection.artifactProvenance,
    onFileHashed: ({
      completedFiles,
      totalFiles: hashTotal,
      completedBytes: hashBytes,
      totalBytes: hashTotalBytes,
    }) => {
      reportProgress(onProgress, `  hashed ${completedFiles}/${hashTotal} files — ${formatBytes(hashBytes)} / ${formatBytes(hashTotalBytes)}`)
    },
  })
  await writeFile(
    path.join(localArchive, "manifest.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
    {
      encoding: "utf8",
      flag: "wx",
      mode: 0o600,
    },
  )
  await verifyArchive({
    directory: localArchive,
    manifest,
  })
  reportProgress(onProgress, "Local archive file inventory and checksums recorded.")
}


function assertCollectionArguments({ args } = {}) {
  if (args.length !== 0) {
    throw new TypeError("Usage: archive:debug")
  }
}

async function collectPreparedArchive({
  sourcePaths,
  packageDirectory,
  localArchive,
  archiveName,
  createdAt,
  onProgress,
  onArchiveCreatedFn,
  activeProcessOwner,
  lockDirectory,
  isProcessAlive,
  tradingMode,
}) {
  try {
    await mkdir(localArchive, {
      recursive: false,
      mode: 0o700,
    })
    const logSelection = await copyArchiveEvidence({
      sourcePaths,
      packageDirectory,
      localArchive,
      activeProcessOwner,
      lockDirectory,
      isProcessAlive,
      onProgress,
      tradingMode,
    })
    await writeAndVerifyLocalArchive({
      localArchive,
      createdAt,
      logSelection,
      onProgress,
    })
    await onArchiveCreatedFn?.({
      directory: localArchive,
      archiveName,
    })
    reportProgress(onProgress, "Local debug archive collected.")
    return {
      archiveName,
      localArchive,
      createdAt,
      matchingTradingLogsAvailable: logSelection.matchingTradingLogsAvailable,
      unmatchedRuntimeSessionId: logSelection.unmatchedRuntimeSessionId,
      logRuntimeSessionId: logSelection.logRuntimeSessionId,
      runtimeIdentityStatus: logSelection.status,
    }
  } catch (error) {
    throw new Error(
      `Debug archive ${archiveName} was not completed. The source folders were left unchanged; any partial local archive remains at ${localArchive}. ${error.message}`,
      { cause: error },
    )
  }
}

export async function runHarvesterDebugArchive({
  args = process.argv.slice(2),
  env = process.env,
  packageDirectory = PACKAGE_DIRECTORY,
  now = () => new Date(),
  createArchiveId = randomUUID,
  onArchiveCreatedFn,
  onProgress = (message) => process.stdout.write(`${message}\n`),
  lockDirectory = path.join(os.homedir(), ".coinzilla", "harvester", "process-locks"),
  isProcessAlive = isHarvesterProcessAlive,
} = {}) {
  assertCollectionArguments({ args })
  const activeProcessOwner = await readActiveHarvesterProcessOwner({
    lockDirectory,
    isProcessAlive,
  })
  const sourcePaths = resolveArchiveSourcePaths({
    packageDirectory,
    env,
  })
  for (const source of sourcePaths) {
    await assertRealDirectory(source.sourceDirectory)
  }
  const createdAt = now().toISOString()
  const archiveName = createHarvesterArchiveDirectoryName({
    createdAt,
    archiveId: createArchiveId(),
  })
  const outputDirectory = path.join(packageDirectory, "archive-output")
  await mkdir(outputDirectory, {
    recursive: true,
    mode: 0o700,
  })
  await assertRealDirectory(outputDirectory)
  const localArchive = path.join(outputDirectory, archiveName)
  return collectPreparedArchive({
    sourcePaths,
    packageDirectory,
    localArchive,
    archiveName,
    createdAt,
    onProgress,
    onArchiveCreatedFn,
    activeProcessOwner,
    lockDirectory,
    isProcessAlive,
    tradingMode: env.TRADING_MODE,
  })
}

function createArchiveCliIdentity({ env = process.env } = {}) {
  const metadata = captureBuildMetadata({
    application: "harvester-debug-archive",
    version: packageMetadata.version,
    cwd: PACKAGE_DIRECTORY,
    env,
  })
  const { source } = metadata
  return [
    `${metadata.application} ${metadata.version}`,
    `commit ${source.commit ?? "unknown"}`,
    `worktree ${source.workingTree}`,
    `node ${process.version}`,
  ].join(" | ")
}

async function main() {
  const args = process.argv.slice(2)
  if (args.length === 1 && args[0] === "--version") {
    process.stdout.write(`${createArchiveCliIdentity()}\n`)
    return
  }
  if (args.length > 0) {
    throw new TypeError("Usage: archive:debug [--version]")
  }
  process.stdout.write(`${createArchiveCliIdentity()}\n`)
  const result = await runHarvesterDebugArchive({ args })
  const summary = [
    "Harvester lightweight debug archive collected and locally verified.",
    `Archive: ${result.archiveName}`,
    `Created: ${result.createdAt}`,
    `Matching trading logs available: ${result.matchingTradingLogsAvailable}`,
    result.matchingTradingLogsAvailable
      ? `Matched runtime: ${result.logRuntimeSessionId}`
      : `Unmatched recovery runtime: ${result.unmatchedRuntimeSessionId}`,
    "Included: all identified testnet/live session evidence as separate sessions, recovery-facts/ and data_commit_hash",
    "Excluded: all data/ (databases/backups), all logs/cumulative/ and unclassified log-root entries",
    `Local archive: ${result.localArchive}`,
  ].join("\n")
  process.stdout.write(`${summary}\n`)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await main()
  } catch (error) {
    process.stderr.write(`Harvester debug archive collection failed: ${error.message}\n`)
    process.exitCode = 1
  }
}
