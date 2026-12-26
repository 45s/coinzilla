import {
  canonicalStringifyOperationalStateValue,
  digestOperationalStateRecord,
  normalizeOperationalStateRecordedAt,
} from "./operational-state-canonical.js"
import { toResult } from "@coinzilla/utils"
import {
  FORMAT_VERSION,
  MAX_RECORD_BYTES,
} from "./helpers/operational-state-fact-schema.js"
import {
  createManifestCheckpoint,
  validateFactInput,
} from "./record-validation.js"
import { createOperationalStateStoreError, FACTS_FILE_NAME, MANIFEST_FILE_NAME } from "./file-store-shared.js"

async function synchronizeOperationalStateBeforeAppend({ syncStreams, writeState }) {
  try {
    await syncStreams()
  } catch (error) {
    if (error.code !== "ENOENT") {
      writeState.syncFailed = true
    }
    throw error
  }
}

async function verifyOperationalStateBeforeAppend({ verifyState, writeState }) {
  try {
    return await verifyState()
  } catch (error) {
    writeState.integrityFailed = true
    throw error
  }
}

function assertDuplicateOperationalStateFactMatches({ existing, input }) {
  if (
    existing.factType !== input.factType ||
    canonicalStringifyOperationalStateValue(existing.data) !== canonicalStringifyOperationalStateValue(input.data)
  ) {
    throw createOperationalStateStoreError("Operational State record ID was reused with a different payload", "DURABLE_FACT_ID_CONFLICT")
  }
}

function validateMarketHistoryCoverageProgress({ state, input, recordedAt }) {
  if (input.factType !== "MARKET_HISTORY_COVERAGE_CONFIRMED") {
    return
  }
  const nowTime = new Date(recordedAt).getTime()
  if (!Number.isSafeInteger(nowTime) || input.data.verifiedAt > nowTime) {
    throw new Error("Market-history coverage verification timestamp cannot be in the future")
  }
  const previousCoverageRecords = state.records.filter((record) =>
    record.factType === "MARKET_HISTORY_COVERAGE_CONFIRMED" &&
    record.data.symbol === input.data.symbol
  )
  let previousCoverage
  for (const record of previousCoverageRecords) {
    if (previousCoverage && record.data.coveredFromTime > previousCoverage.data.coveredFromTime) {
      throw new Error(`Existing durable market-history coverage narrows the verified history window for ${input.data.symbol}`)
    }
    if (previousCoverage && record.data.verifiedAt < previousCoverage.data.verifiedAt) {
      throw new Error(`Existing durable market-history coverage verification timestamp regresses for ${input.data.symbol}`)
    }
    previousCoverage = record
  }
  if (previousCoverage && input.data.coveredFromTime > previousCoverage.data.coveredFromTime) {
    throw new Error(`Market-history coverage must not narrow the verified history window for ${input.data.symbol}`)
  }
  if (previousCoverage && input.data.verifiedAt < previousCoverage.data.verifiedAt) {
    throw new Error(`Market-history coverage verification timestamp must be monotonic for ${input.data.symbol}`)
  }
}

function createOperationalStateAppendRecord({ store, state, input, recordedAt }) {
  const sequence = (BigInt(state.manifest.sequence) + 1n).toString()
  const body = {
    formatVersion: FORMAT_VERSION,
    schemaVersion: store.schemaVersion,
    sequence,
    factId: input.factId,
    factType: input.factType,
    runtimeSessionId: input.runtimeSessionId,
    recordedAt,
    previousDigest: state.lastRecord.digest,
    data: input.data,
  }
  const record = { ...body,
digest: digestOperationalStateRecord(body) }
  const line = canonicalStringifyOperationalStateValue(record)
  if (Buffer.byteLength(line, "utf8") > MAX_RECORD_BYTES) {
    throw new RangeError(`Operational State record exceeds the ${MAX_RECORD_BYTES} byte limit`)
  }
  return { record,
line }
}

async function writeOperationalStateFactRecord({ store, line, writeState }) {
  const logHandle = await store.fileSystem.open(store.logPath, "a", 0o600)
  try {
    writeState.factWriteStarted = true
    await logHandle.writeFile(`${line}\n`, "utf8")
    await logHandle.sync()
  } finally {
    await logHandle.close()
  }
}

async function writeOperationalStateManifestCheckpoint({ store, state, record, writeState }) {
  const checkpoint = createManifestCheckpoint({
    schemaVersion: store.schemaVersion,
    record,
    previousManifestDigest: state.manifest.digest,
  })
  const manifestLine = canonicalStringifyOperationalStateValue(checkpoint)
  if (Buffer.byteLength(manifestLine, "utf8") > MAX_RECORD_BYTES) {
    throw new RangeError(`Committed-head manifest checkpoint exceeds the ${MAX_RECORD_BYTES} byte limit`)
  }
  const manifestHandle = await store.fileSystem.open(store.manifestPath, "a", 0o600)
  try {
    writeState.manifestWriteStarted = true
    await manifestHandle.writeFile(`${manifestLine}\n`, "utf8")
    await manifestHandle.sync()
  } finally {
    await manifestHandle.close()
  }
}

function handleOperationalStateAppendFailure({ store, writeState, error }) {
  if (writeState.factWriteStarted || writeState.manifestWriteStarted) {
    error.code = "DURABLE_FACTS_COMMIT_UNCERTAIN"
    store.writeBlocked = error
  } else if (writeState.integrityFailed) {
    if (!error.code) {
      error.code = "DURABLE_FACTS_INTEGRITY_FAILED"
    }
    store.writeBlocked = error
  } else if (writeState.syncFailed) {
    if (!error.code) {
      error.code = "DURABLE_FACTS_VERIFICATION_FAILED"
    }
    store.writeBlocked = error
  } else if (!error.code) {
    error.code = "DURABLE_FACTS_APPEND_FAILED"
  }
  return toResult({ error })
}

function createDuplicateOperationalStateAppendResult({ existing }) {
  return toResult({
    data: {
      durable: true,
      duplicate: true,
      record: existing,
    },
  })
}

function createCommittedOperationalStateAppendResult({ verified }) {
  return toResult({
    data: {
      durable: true,
      duplicate: false,
      record: verified.lastRecord,
      lastCommittedSequence: verified.manifest.sequence,
      lastCommittedDigest: verified.manifest.lastCommittedDigest,
    },
  })
}

function findDuplicateOperationalStateAppend({ state, input }) {
  const existing = state.records.find((record) => record.factId === input.factId)
  if (!existing) {
    return null
  }
  assertDuplicateOperationalStateFactMatches({ existing,
input })
  return createDuplicateOperationalStateAppendResult({ existing })
}

async function persistOperationalStateAppend({
  store,
  state,
  input,
  recordedAt,
  writeState,
  verifyState,
}) {
  const { record, line } = createOperationalStateAppendRecord({
    store,
    state,
    input,
    recordedAt,
  })
  await writeOperationalStateFactRecord({ store,
line,
writeState })
  await writeOperationalStateManifestCheckpoint({ store,
state,
record,
writeState })
  const verified = await verifyState()
  return createCommittedOperationalStateAppendResult({ verified })
}

async function appendOperationalStateFact({ store, assertStoreWritable, syncStreams, verifyState, fact }) {
  const writeState = {
    factWriteStarted: false,
    manifestWriteStarted: false,
    syncFailed: false,
    integrityFailed: false,
  }
  try {
    assertStoreWritable()
    await synchronizeOperationalStateBeforeAppend({ syncStreams,
writeState })
    const state = await verifyOperationalStateBeforeAppend({ verifyState,
writeState })
    const input = validateFactInput({
      fact,
      runtimeSessionId: store.runtimeSessionId,
      validateStrategySubmissionOwnership: store.validateStrategySubmissionOwnership,
      strategyFactValidators: store.strategyFactValidators,
    })
    const duplicate = findDuplicateOperationalStateAppend({ state,
input })
    if (duplicate) {
      return duplicate
    }
    const recordedAt = normalizeOperationalStateRecordedAt(store.now())
    validateMarketHistoryCoverageProgress({ state,
input,
recordedAt })
    return await persistOperationalStateAppend({
      store,
      state,
      input,
      recordedAt,
      writeState,
      verifyState,
    })
  } catch (error) {
    return handleOperationalStateAppendFailure({ store,
writeState,
error })
  }
}

export function createOperationalStateStoreAppender({
  store,
  serialize,
  assertStoreWritable,
  syncStreams,
  verifyState,
}) {
  return (fact) => serialize(() => appendOperationalStateFact({
    store,
    assertStoreWritable,
    syncStreams,
    verifyState,
    fact,
  }))
}
