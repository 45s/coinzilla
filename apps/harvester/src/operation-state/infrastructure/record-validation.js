import { createOperationalStateIntegrityError } from "./operational-state-integrity-error.js"

import {
  canonicalStringifyOperationalStateValue,
  digestOperationalStateRecord,
  requireNonEmptyString,
} from "./operational-state-canonical.js"
import {
  FORMAT_VERSION,
  MAX_FACT_ID_LENGTH,
  MAX_RUNTIME_SESSION_ID_LENGTH,
  SEQUENCE_PATTERN,
  SHA256_PATTERN,
} from "./helpers/operational-state-fact-schema.js"
import { FACT_TYPES, validateFactData } from "./fact-validation.js"

export function validateFactInput({ fact, runtimeSessionId, validateStrategySubmissionOwnership, strategyFactValidators }) {
  if (!fact || typeof fact !== "object" || Array.isArray(fact)) {
    throw new TypeError("Operational State record must be an object")
  }
  const factId = requireNonEmptyString({ value: fact.factId,
field: "factId",
maxLength: MAX_FACT_ID_LENGTH })
  const factType = requireNonEmptyString({ value: fact.factType,
field: "factType",
maxLength: 64 })
  if ((!FACT_TYPES.includes(factType) && strategyFactValidators?.supports?.(factType) !== true) || factType === "LEDGER_INITIALIZED") {
    throw createOperationalStateIntegrityError({ code: "HARVESTER_OPERATIONAL_STATE_FACT_TYPE_NOT_ALLOWLISTED",
message: `Operational State record type is not allowlisted: ${factType}`,
context: { factType } })
  }
  return {
    factId,
    factType,
runtimeSessionId: requireNonEmptyString({
      value: runtimeSessionId,
field: "runtimeSessionId",
maxLength: MAX_RUNTIME_SESSION_ID_LENGTH,
    }),
data: validateFactData({
      factType,
      data: fact.data,
      factId,
      runtimeSessionId,
      validateStrategySubmissionOwnership,
      strategyFactValidators,
      operation: "append",
    }),
  }
}

function assertCanonicalRecordedAt(recordedAt) {
  const parsedDate = new Date(recordedAt)
  if (!Number.isFinite(parsedDate.getTime()) || parsedDate.toISOString() !== recordedAt) {
    throw createOperationalStateIntegrityError({ code: "HARVESTER_OPERATIONAL_STATE_RECORDED_AT_INVALID",
message: "Operational State recorded-at timestamp is not canonical ISO-8601" })
  }
}

function assertOperationalStateRecordEnvelopeShape({ record, schemaVersion }) {
  if (!record || typeof record !== "object" || Array.isArray(record)) {
    throw new TypeError("Operational State record must be an object")
  }
  const expectedKeys = [
    "data",
    "digest",
    "factId",
    "factType",
    "formatVersion",
    "previousDigest",
    "recordedAt",
    "runtimeSessionId",
    "schemaVersion",
    "sequence",
  ]
  if (canonicalStringifyOperationalStateValue(Object.keys(record).sort()) !== canonicalStringifyOperationalStateValue(expectedKeys)) {
    throw createOperationalStateIntegrityError({
      code: "HARVESTER_OPERATIONAL_STATE_ENVELOPE_FIELDS_INVALID",
      message: "Operational State record contains missing or unknown envelope fields",
    })
  }
  if (record.formatVersion !== FORMAT_VERSION || record.schemaVersion !== schemaVersion) {
    throw createOperationalStateIntegrityError({
      code: "HARVESTER_OPERATIONAL_STATE_SCHEMA_UNSUPPORTED",
      message: "Operational State record format/schema version is unsupported",
    })
  }
}

function assertOperationalStateRecordEnvelope({
  record,
  schemaVersion,
  expectedSequence,
  index,
  strategyFactValidators,
}) {
  assertOperationalStateRecordEnvelopeShape({ record,
schemaVersion })
  if (typeof record.sequence !== "string" || !SEQUENCE_PATTERN.test(record.sequence)) {
    throw createOperationalStateIntegrityError({
      code: "HARVESTER_OPERATIONAL_STATE_SEQUENCE_INVALID",
      message: "Operational State record sequence must be a canonical base-10 string",
    })
  }
  if (record.sequence !== expectedSequence) {
    throw createOperationalStateIntegrityError({
      code: "HARVESTER_OPERATIONAL_STATE_SEQUENCE_GAP",
      message: `Operational State record sequence gap or reordering at record ${index}`,
      context: { index },
    })
  }
  requireNonEmptyString({
    value: record.factId,
    field: "record.factId",
    maxLength: MAX_FACT_ID_LENGTH,
  })
  requireNonEmptyString({
    value: record.factType,
    field: "record.factType",
    maxLength: 64,
  })
  if (!FACT_TYPES.includes(record.factType) && strategyFactValidators?.supports?.(record.factType) !== true) {
    throw createOperationalStateIntegrityError({
      code: "HARVESTER_OPERATIONAL_STATE_FACT_TYPE_NOT_ALLOWLISTED",
      message: `Operational State record type is not allowlisted: ${record.factType}`,
      context: { factType: record.factType },
    })
  }
  requireNonEmptyString({
    value: record.runtimeSessionId,
    field: "record.runtimeSessionId",
    maxLength: MAX_RUNTIME_SESSION_ID_LENGTH,
  })
  const recordedAt = requireNonEmptyString({
    value: record.recordedAt,
    field: "record.recordedAt",
  })
  assertCanonicalRecordedAt(recordedAt)
}

function assertOperationalStateRecordSequenceIntegrity({ record, index, previousDigest, schemaVersion }) {
  if (index === 0) {
    if (
      record.sequence !== "0" ||
      record.factId !== "durable-facts:genesis" ||
      record.factType !== "LEDGER_INITIALIZED" ||
      record.previousDigest !== null ||
      canonicalStringifyOperationalStateValue(record.data) !== canonicalStringifyOperationalStateValue({ schemaVersion })
    ) {
      throw createOperationalStateIntegrityError({ code: "HARVESTER_OPERATIONAL_STATE_GENESIS_MISSING",
message: "Operational State Store record stream must begin with its explicit genesis record" })
    }
  } else {
    if (record.factType === "LEDGER_INITIALIZED") {
      throw createOperationalStateIntegrityError({ code: "HARVESTER_OPERATIONAL_STATE_DUPLICATE_GENESIS",
message: "Operational State Store record stream contains a second genesis record" })
    }
    if (record.previousDigest !== previousDigest) {
      throw createOperationalStateIntegrityError({ code: "HARVESTER_OPERATIONAL_STATE_PREVIOUS_DIGEST_MISMATCH",
message: "Operational State record previous-digest chain is broken" })
    }
  }
  if (record.previousDigest !== null && !SHA256_PATTERN.test(record.previousDigest)) {
    throw createOperationalStateIntegrityError({ code: "HARVESTER_OPERATIONAL_STATE_PREVIOUS_DIGEST_INVALID",
message: "Operational State record previousDigest must be a SHA-256 digest or null for genesis" })
  }
}

function assertOperationalStateRecordPayloadIntegrity({ record, index, schemaVersion, validateStrategySubmissionOwnership, strategyFactValidators }) {
  if (!SHA256_PATTERN.test(record.digest ?? "")) {
    throw createOperationalStateIntegrityError({ code: "HARVESTER_OPERATIONAL_STATE_DIGEST_INVALID",
message: "Operational State record digest is malformed" })
  }
  validateFactData({
    factType: record.factType,
    data: record.data,
    factId: record.factId,
    runtimeSessionId: record.runtimeSessionId,
    validateStrategySubmissionOwnership,
    strategyFactValidators,
    operation: "read",
  })
  if (index === 0 && record.data.schemaVersion !== schemaVersion) {
    throw createOperationalStateIntegrityError({ code: "HARVESTER_OPERATIONAL_STATE_GENESIS_SCHEMA_MISMATCH",
message: "Operational State Store genesis schema version does not match the stream schema" })
  }
  if (digestOperationalStateRecord(record) !== record.digest) {
    throw createOperationalStateIntegrityError({ code: "HARVESTER_OPERATIONAL_STATE_DIGEST_MISMATCH",
message: `Operational State record digest mismatch at sequence ${record.sequence}`,
context: { sequence: record.sequence } })
  }
}

export function validateFactRecord({ record, schemaVersion, expectedSequence, previousDigest, index, validateStrategySubmissionOwnership, strategyFactValidators }) {
  assertOperationalStateRecordEnvelope({
    record,
    schemaVersion,
    expectedSequence,
    index,
    strategyFactValidators,
  })
  assertOperationalStateRecordSequenceIntegrity({
    record,
    index,
    previousDigest,
    schemaVersion,
  })
  assertOperationalStateRecordPayloadIntegrity({
    record,
    index,
    schemaVersion,
    validateStrategySubmissionOwnership,
    strategyFactValidators,
  })
}

export function createManifestCheckpoint({ schemaVersion, record, previousManifestDigest }) {
  const body = {
    formatVersion: FORMAT_VERSION,
    schemaVersion,
sequence: record.sequence,
lastCommittedDigest: record.digest,
recordCount: (BigInt(record.sequence) + 1n).toString(),
    previousManifestDigest,
  }
  return { ...body,
digest: digestOperationalStateRecord(body) }
}

function validateManifestCheckpointShape({ checkpoint }) {
  if (!checkpoint || typeof checkpoint !== "object" || Array.isArray(checkpoint)) {
    throw new TypeError("Committed-head manifest checkpoint must be an object")
  }
  const expectedKeys = [
    "digest", "formatVersion", "lastCommittedDigest", "previousManifestDigest",
    "recordCount", "schemaVersion", "sequence",
  ]
  if (canonicalStringifyOperationalStateValue(Object.keys(checkpoint).sort()) !== canonicalStringifyOperationalStateValue(expectedKeys)) {
    throw createOperationalStateIntegrityError({ code: "HARVESTER_OPERATIONAL_STATE_HEAD_MANIFEST_FIELDS_INVALID",
message: "Committed-head manifest contains missing or unknown fields" })
  }
}

function validateManifestCheckpointVersionAndPosition({ checkpoint, schemaVersion, expectedSequence, index }) {
  if (checkpoint.formatVersion !== FORMAT_VERSION || checkpoint.schemaVersion !== schemaVersion) {
    throw createOperationalStateIntegrityError({ code: "HARVESTER_OPERATIONAL_STATE_HEAD_MANIFEST_SCHEMA_UNSUPPORTED",
message: "Committed-head manifest format/schema version is unsupported" })
  }
  if (typeof checkpoint.sequence !== "string" || !SEQUENCE_PATTERN.test(checkpoint.sequence) ||
      checkpoint.sequence !== expectedSequence) {
    throw createOperationalStateIntegrityError({ code: "HARVESTER_OPERATIONAL_STATE_HEAD_MANIFEST_SEQUENCE_GAP",
message: `Committed-head manifest sequence gap or reordering at record ${index}`,
context: { index } })
  }
  if (checkpoint.recordCount !== String(index + 1)) {
    throw createOperationalStateIntegrityError({ code: "HARVESTER_OPERATIONAL_STATE_HEAD_MANIFEST_COUNT_MISMATCH",
message: "Committed-head manifest record count does not match its sequence" })
  }
}

function validateManifestCheckpointLinkage({ checkpoint, factRecord, previousManifestDigest }) {
  if (checkpoint.lastCommittedDigest !== factRecord.digest) {
    throw createOperationalStateIntegrityError({ code: "HARVESTER_OPERATIONAL_STATE_HEAD_MANIFEST_FACT_MISMATCH",
message: "Committed-head manifest does not reference the matching fact record" })
  }
  if (checkpoint.previousManifestDigest !== previousManifestDigest) {
    throw createOperationalStateIntegrityError({ code: "HARVESTER_OPERATIONAL_STATE_HEAD_MANIFEST_PREVIOUS_DIGEST_MISMATCH",
message: "Committed-head manifest previous-digest chain is broken" })
  }
  if (checkpoint.previousManifestDigest !== null && !SHA256_PATTERN.test(checkpoint.previousManifestDigest)) {
    throw createOperationalStateIntegrityError({ code: "HARVESTER_OPERATIONAL_STATE_HEAD_MANIFEST_PREVIOUS_DIGEST_INVALID",
message: "Committed-head manifest previous digest is malformed" })
  }
}

function validateManifestCheckpointDigest({ checkpoint }) {
  if (!SHA256_PATTERN.test(checkpoint.digest ?? "") || digestOperationalStateRecord(checkpoint) !== checkpoint.digest) {
    throw createOperationalStateIntegrityError({ code: "HARVESTER_OPERATIONAL_STATE_HEAD_MANIFEST_DIGEST_MISMATCH",
message: `Committed-head manifest digest mismatch at sequence ${checkpoint.sequence}`,
context: { sequence: checkpoint.sequence } })
  }
}

export function validateManifestCheckpoint({ checkpoint, schemaVersion, factRecord, expectedSequence, previousManifestDigest, index }) {
  validateManifestCheckpointShape({ checkpoint })
  validateManifestCheckpointVersionAndPosition({ checkpoint,
    schemaVersion,
    expectedSequence,
    index })
  validateManifestCheckpointLinkage({ checkpoint,
    factRecord,
    previousManifestDigest })
  validateManifestCheckpointDigest({ checkpoint })
}

export function parseJsonLines({ source, label }) {
  if (typeof source !== "string" || !source.endsWith("\n")) {
    throw createOperationalStateIntegrityError({ code: "HARVESTER_OPERATIONAL_STATE_RECORD_TERMINATOR_MISSING",
message: `${label} must end with a complete newline-terminated record`,
context: { label } })
  }
  const lines = source.slice(0, -1).split("\n")
  if (lines.length === 0 || lines.some((line) => line === "")) {
    throw createOperationalStateIntegrityError({ code: "HARVESTER_OPERATIONAL_STATE_PARTIAL_RECORD",
message: `${label} contains an empty or partial record`,
context: { label } })
  }
  const records = []
  for (const [index, line] of lines.entries()) {
    const parsed = JSON.parse(line)
    if (canonicalStringifyOperationalStateValue(parsed) !== line) {
      throw createOperationalStateIntegrityError({ code: "HARVESTER_OPERATIONAL_STATE_JSON_NONCANONICAL",
message: `${label} is not canonical JSON at line ${index + 1}`,
context: { label,
line: index + 1 } })
    }
    records.push(parsed)
  }
  return records
}
