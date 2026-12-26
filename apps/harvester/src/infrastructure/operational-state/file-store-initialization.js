import path from "node:path"
import {
  canonicalStringifyOperationalStateValue,
  digestOperationalStateRecord,
  normalizeOperationalStateRecordedAt,
} from "./operational-state-canonical.js"
import { toResult } from "@coinzilla/utils"
import {
  FORMAT_VERSION,
} from "./helpers/operational-state-fact-schema.js"
import {
  createManifestCheckpoint,
} from "./record-validation.js"
import { createOperationalStateStoreError, FACTS_FILE_NAME, MANIFEST_FILE_NAME } from "./file-store-shared.js"

async function writeOperationalStateGenesisFact({ store, genesisRecord, writeState }) {
  const logHandle = await store.fileSystem.open(store.logPath, "wx", 0o600)
  try {
    writeState.factWriteStarted = true
    await logHandle.writeFile(`${canonicalStringifyOperationalStateValue(genesisRecord)}\n`, "utf8")
    await logHandle.sync()
  } finally {
    await logHandle.close()
  }
}

async function writeOperationalStateGenesisManifest({ store, genesisCheckpointBody, writeState }) {
  const manifestHandle = await store.fileSystem.open(store.manifestPath, "wx", 0o600)
  try {
    writeState.manifestWriteStarted = true
    await manifestHandle.writeFile(`${canonicalStringifyOperationalStateValue(genesisCheckpointBody)}\n`, "utf8")
    await manifestHandle.sync()
  } finally {
    await manifestHandle.close()
  }
}

async function collectMissingOperationalStateDirectories({ store }) {
  const missingDirectories = []
  let currentDirectory = store.absoluteDirectory
  while (true) {
    try {
      const stat = await store.fileSystem.lstat(currentDirectory)
      if (stat.isSymbolicLink() || !stat.isDirectory()) {
        throw new Error("Operational State Store directory ancestors must be real directories")
      }
      break
    } catch (error) {
      if (error.code !== "ENOENT") {
        throw error
      }
      missingDirectories.push(currentDirectory)
      const parentDirectory = path.dirname(currentDirectory)
      if (parentDirectory === currentDirectory) {
        throw error
      }
      currentDirectory = parentDirectory
    }
  }
  return missingDirectories
}

async function syncOperationalStateDirectory({ store, directory }) {
  // Node.js cannot open directory handles on Windows. File contents are still
  // fsynced individually; directory-entry fsync is available only on POSIX.
  if (process.platform === "win32") {
    return
  }
  const handle = await store.fileSystem.open(directory, "r")
  try {
    await handle.sync()
  } finally {
    await handle.close()
  }
}

async function syncCreatedOperationalStateDirectoryEntries({ store, createdDirectories }) {
  const directories = [...createdDirectories].reverse()
  for (const createdDirectory of directories) {
    await syncOperationalStateDirectory({
      store,
      directory: path.dirname(createdDirectory),
    })
  }
}

async function prepareOperationalStateDirectory({ store }) {
  const createdDirectories = await collectMissingOperationalStateDirectories({ store })
  await store.fileSystem.mkdir(store.absoluteDirectory, {
    recursive: true,
    mode: 0o700,
  })
  const directoryStat = await store.fileSystem.lstat(store.absoluteDirectory)
  if (directoryStat.isSymbolicLink() || !directoryStat.isDirectory()) {
    throw new Error("Operational State Store record initialization requires a real directory")
  }
  const entries = await store.fileSystem.readdir(store.absoluteDirectory)
  if (entries.length > 0) {
    throw new Error("Operational State Store record initialization refuses to overwrite an existing directory")
  }
  if (supportsPosixModeBits) {
    await store.fileSystem.chmod(store.absoluteDirectory, 0o700)
  }
  return createdDirectories
}

function createOperationalStateGenesisRecord({ store }) {
  const recordedAt = normalizeOperationalStateRecordedAt(store.now())
  const genesisBody = {
    formatVersion: FORMAT_VERSION,
    schemaVersion: store.schemaVersion,
    sequence: "0",
    factId: "durable-facts:genesis",
    factType: "LEDGER_INITIALIZED",
    runtimeSessionId: store.runtimeSessionId,
    recordedAt,
    previousDigest: null,
    data: { schemaVersion: store.schemaVersion },
  }
  return {
    ...genesisBody,
    digest: digestOperationalStateRecord(genesisBody),
  }
}

async function initializeOperationalStateStore({ store, assertStoreWritable, syncStreams, verifyState }) {
  const writeState = {
    factWriteStarted: false,
    manifestWriteStarted: false,
  }
  try {
    assertStoreWritable()
    const createdDirectories = await prepareOperationalStateDirectory({ store })
    const genesisRecord = createOperationalStateGenesisRecord({ store })
    await writeOperationalStateGenesisFact({ store,
      genesisRecord,
      writeState })
    const genesisCheckpointBody = createManifestCheckpoint({
      schemaVersion: store.schemaVersion,
      record: genesisRecord,
      previousManifestDigest: null,
    })
    await writeOperationalStateGenesisManifest({ store,
      genesisCheckpointBody,
      writeState })
    await syncStreams()
    await syncCreatedOperationalStateDirectoryEntries({
      store,
      createdDirectories,
    })
    const verified = await verifyState()
    return toResult({
      data: {
        durable: true,
        record: verified.lastRecord,
        lastCommittedSequence: verified.manifest.sequence,
        lastCommittedDigest: verified.manifest.lastCommittedDigest,
      },
    })
  } catch (error) {
    if (writeState.factWriteStarted || writeState.manifestWriteStarted) {
      error.code = "DURABLE_FACTS_COMMIT_UNCERTAIN"
      store.writeBlocked = error
    } else if (!error.code) {
      error.code = "DURABLE_FACTS_INITIALIZATION_FAILED"
    }
    return toResult({ error })
  }
}

async function initializeOperationalStateStoreIfEmpty({ store, assertStoreWritable, syncStreams, verifyState }) {
  try {
    assertStoreWritable()
    let directoryStat
    try {
      directoryStat = await store.fileSystem.lstat(store.absoluteDirectory)
    } catch (error) {
      if (error.code !== "ENOENT") {
        throw error
      }
      return await createInitialOperationalStateLedger({
        store,
        assertStoreWritable,
        syncStreams,
        verifyState,
      })
    }
    if (directoryStat.isSymbolicLink() || !directoryStat.isDirectory()) {
      throw createOperationalStateStoreError(
        "Operational State Store path must be a real directory, not a symlink",
        "DURABLE_FACTS_DIRECTORY_INVALID",
      )
    }
    const entries = await store.fileSystem.readdir(store.absoluteDirectory)
    if (entries.length === 0) {
      return await createInitialOperationalStateLedger({
        store,
        assertStoreWritable,
        syncStreams,
        verifyState,
      })
    }
    const hasBothStreams = entries.length === 2 &&
      entries.includes(FACTS_FILE_NAME) &&
      entries.includes(MANIFEST_FILE_NAME)
    if (!hasBothStreams) {
      throw createOperationalStateStoreError(
        "Operational State Store directory must contain exactly facts.jsonl and manifest.jsonl; " +
          "refusing to initialize or overwrite unexpected or partial contents",
        "DURABLE_FACTS_LEDGER_INCOMPLETE",
      )
    }
    return toResult({
      data: {
        ready: true,
        initialized: false,
      },
    })
  } catch (error) {
    if (!error.code) {
      error.code = "DURABLE_FACTS_INITIALIZATION_FAILED"
    }
    return toResult({ error })
  }
}

async function createInitialOperationalStateLedger({ store, assertStoreWritable, syncStreams, verifyState }) {
  const initialized = await initializeOperationalStateStore({
    store,
    assertStoreWritable,
    syncStreams,
    verifyState,
  })
  if (initialized?.ok !== true) {
    return initialized
  }
  return toResult({
    data: {
      ...initialized.data,
      ready: true,
      initialized: true,
    },
  })
}

export function createOperationalStateStoreInitializeIfEmpty({ store, serialize, assertStoreWritable, syncStreams, verifyState }) {
  return () => serialize(() => initializeOperationalStateStoreIfEmpty({
    store,
    assertStoreWritable,
    syncStreams,
    verifyState,
  }))
}

export function createOperationalStateStoreInitializer({
  store,
  serialize,
  assertStoreWritable,
  syncStreams,
  verifyState,
}) {
  return () => serialize(() => initializeOperationalStateStore({
    store,
    assertStoreWritable,
    syncStreams,
    verifyState,
  }))
}
