import * as nodeFileSystem from "node:fs/promises"
import path from "node:path"
import { requireNonEmptyString } from "./operational-state-canonical.js"
import {
  DEFAULT_SCHEMA_VERSION,
  MAX_RUNTIME_SESSION_ID_LENGTH,
} from "./helpers/operational-state-fact-schema.js"
import {
  parseJsonLines,
  validateFactRecord,
  validateManifestCheckpoint,
} from "./record-validation.js"
import { FACTS_FILE_NAME, MANIFEST_FILE_NAME } from "./file-store-shared.js"

const operationQueues = new Map()
const supportsPosixModeBits = process.platform !== "win32"


export function createOperationalStateStoreContext({
  directory,
  runtimeSessionId,
  schemaVersion = DEFAULT_SCHEMA_VERSION,
  now = () => new Date(),
  fileSystem = nodeFileSystem,
  validateStrategySubmissionOwnership,
  strategyFactValidators,
}) {
  const resolvedDirectory = requireNonEmptyString({ value: directory,
field: "directory" })
  const resolvedRuntimeSessionId = requireNonEmptyString({
    value: runtimeSessionId,
    field: "runtimeSessionId",
    maxLength: MAX_RUNTIME_SESSION_ID_LENGTH,
  })
  if (!Number.isSafeInteger(schemaVersion) || schemaVersion < 1) {
    throw new TypeError("Operational State Store record schemaVersion must be a positive safe integer")
  }
  if (typeof now !== "function") {
    throw new TypeError("Operational State Store record now must be a function")
  }
  for (const method of ["mkdir", "open", "readFile", "readdir", "lstat", "chmod"]) {
    if (typeof fileSystem?.[method] !== "function") {
      throw new TypeError(`Operational State Store record fileSystem requires ${method}`)
    }
  }

  const absoluteDirectory = path.resolve(resolvedDirectory)
  return {
    runtimeSessionId: resolvedRuntimeSessionId,
    schemaVersion,
    now,
    fileSystem,
    validateStrategySubmissionOwnership,
    strategyFactValidators,
    absoluteDirectory,
    logPath: path.join(absoluteDirectory, FACTS_FILE_NAME),
    manifestPath: path.join(absoluteDirectory, MANIFEST_FILE_NAME),
    writeBlocked: null,
  }
}

export function createOperationalStateStoreCoordination({ store }) {
  const assertStoreWritable = () => {
    if (store.writeBlocked) {
      throw store.writeBlocked
    }
  }

  const serialize = (task) => {
    const previous = operationQueues.get(store.absoluteDirectory) ?? Promise.resolve()
    const next = previous.then(task, task)
    operationQueues.set(store.absoluteDirectory, next.then(() => undefined, () => undefined))
    return next
  }

  const syncFile = async (filePath) => {
    const handle = await store.fileSystem.open(filePath, "r+")
    try {
      await handle.sync()
    } finally {
      await handle.close()
    }
  }

  const syncStreams = async () => {
    await syncFile(store.logPath)
    await syncFile(store.manifestPath)
  }

  return { assertStoreWritable,
serialize,
syncStreams }
}

async function assertOperationalStateStoreDirectoryIsSafe({ store }) {
  const directoryStat = await store.fileSystem.lstat(store.absoluteDirectory)
  if (directoryStat.isSymbolicLink() || !directoryStat.isDirectory()) {
    throw new Error("Operational State Store record directory must be a real directory, not a symlink")
  }
  if (
    supportsPosixModeBits &&
    ((directoryStat.mode & 0o077) !== 0 || (directoryStat.mode & 0o700) !== 0o700)
  ) {
    throw new Error("Operational State Store record directory permissions must be private (0700)")
  }
  const entries = await store.fileSystem.readdir(store.absoluteDirectory)
  const unexpectedEntries = entries.filter((entry) =>
    ![FACTS_FILE_NAME, MANIFEST_FILE_NAME].includes(entry)
  )
  if (unexpectedEntries.length > 0) {
    throw new Error("Operational State Store record directory contains an unresolved temporary or unexpected file")
  }
}

async function assertOperationalStateStoreStreamsAreSafe({ store }) {
  const [logStat, manifestStat] = await Promise.all([
    store.fileSystem.lstat(store.logPath),
    store.fileSystem.lstat(store.manifestPath),
  ])
  if (
    logStat.isSymbolicLink() ||
    !logStat.isFile() ||
    manifestStat.isSymbolicLink() ||
    !manifestStat.isFile()
  ) {
    throw new Error("Operational State Store record streams must be regular files, not symlinks")
  }
  if (
    supportsPosixModeBits &&
    [logStat, manifestStat].some((stat) =>
      (stat.mode & 0o077) !== 0 || (stat.mode & 0o600) !== 0o600
    )
  ) {
    throw new Error("Operational State Store record streams must use private file permissions (0600)")
  }
}

async function readOperationalStateStoreStreams({ store }) {
  const [rawLog, rawManifest] = await Promise.all([
    store.fileSystem.readFile(store.logPath, "utf8"),
    store.fileSystem.readFile(store.manifestPath, "utf8"),
  ])
  return { rawLog,
rawManifest }
}

function validateOperationalStateStoreStreams({ store, rawLog, rawManifest }) {
  const records = parseJsonLines({
    source: rawLog,
    label: "Operational State Store record log",
  })
  const checkpoints = parseJsonLines({
    source: rawManifest,
    label: "Committed-head manifest journal",
  })
  if (checkpoints.length < records.length) {
    throw new Error("Operational State record exists beyond the committed-head manifest journal")
  }
  if (checkpoints.length > records.length) {
    throw new Error("Committed-head manifest journal is ahead of the Operational State Store record log")
  }
  const factIds = new Set()
  let previousFactDigest = null
  let previousManifestDigest = null
  for (let index = 0; index < records.length; index += 1) {
    const expectedSequence = BigInt(index).toString()
    const record = records[index]
    validateFactRecord({
      record,
      schemaVersion: store.schemaVersion,
      expectedSequence,
      previousDigest: previousFactDigest,
      index,
      validateStrategySubmissionOwnership: store.validateStrategySubmissionOwnership,
      strategyFactValidators: store.strategyFactValidators,
    })
    if (factIds.has(record.factId)) {
      throw new Error("Operational State record identity is duplicated in the append-only stream")
    }
    factIds.add(record.factId)
    const checkpoint = checkpoints[index]
    validateManifestCheckpoint({
      checkpoint,
      schemaVersion: store.schemaVersion,
      factRecord: record,
      expectedSequence,
      previousManifestDigest,
      index,
    })
    previousFactDigest = record.digest
    previousManifestDigest = checkpoint.digest
  }
  return {
    records,
    checkpoints,
    manifest: checkpoints.at(-1),
    lastRecord: records.at(-1),
  }
}

export function createOperationalStateStoreVerifier({ store }) {
  return async function verifyState() {
    await assertOperationalStateStoreDirectoryIsSafe({ store })
    await assertOperationalStateStoreStreamsAreSafe({ store })
    const { rawLog, rawManifest } = await readOperationalStateStoreStreams({ store })
    const verified = validateOperationalStateStoreStreams({ store,
rawLog,
rawManifest })
    await syncOperationalStateDirectory({
      store,
      directory: store.absoluteDirectory,
    })
    return verified
  }
}
