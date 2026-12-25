import assert from "node:assert/strict"
import test from "node:test"
import {
  FORMAT_VERSION,
  DEFAULT_SCHEMA_VERSION,
  MAX_FACT_ID_LENGTH,
  MAX_RUNTIME_SESSION_ID_LENGTH,
  MAX_FACT_DATA_BYTES,
  MAX_RECORD_BYTES,
  SHA256_PATTERN,
  SEQUENCE_PATTERN,
} from "./operational-state-fact-schema.js"
import { FACT_TYPES } from "../fact-validation.js"

test("exports stable schema limits and fact type allowlist", () => {
  assert.equal(FORMAT_VERSION, 1, "The durable Operational State format version must remain stable.")
  assert.equal(DEFAULT_SCHEMA_VERSION, 1, "The default durable fact schema version must remain stable.")
  assert.equal(MAX_FACT_ID_LENGTH, 256, "The generic fact identity length limit must remain bounded.")
  assert.equal(MAX_RUNTIME_SESSION_ID_LENGTH, 256, "The runtime session identity length limit must remain bounded.")
  assert.equal(MAX_FACT_DATA_BYTES, 64 * 1024, "The generic fact data size limit must remain bounded.")
  assert.equal(MAX_RECORD_BYTES, 128 * 1024, "The durable record size limit must remain bounded.")
  assert.equal(SHA256_PATTERN.test("a".repeat(64)), true, "The SHA-256 schema must accept canonical lowercase hexadecimal digests.")
  assert.equal(SHA256_PATTERN.test("g".repeat(64)), false, "The SHA-256 schema must reject non-hexadecimal digest characters.")
  assert.equal(SEQUENCE_PATTERN.test("0"), true, "The durable sequence schema must accept zero.")
  assert.equal(SEQUENCE_PATTERN.test("01"), false, "The durable sequence schema must reject non-canonical leading-zero values.")
  assert.equal(Object.isFrozen(FACT_TYPES), true, "The generic fact type allowlist must remain immutable.")
  assert.equal(FACT_TYPES.includes("PROCESS_STARTED"), true, "The generic fact allowlist must retain process lifecycle facts.")
  assert.equal(FACT_TYPES.includes("RECOVERY_SELLER_MIXED_SELL_RECONCILED"), false, "Historical LPR reconciliation facts must be validated by the LPR-owned strategy validator, not the generic infrastructure allowlist.")
  assert.equal(FACT_TYPES.includes("LEGACY_POSITION_REDUCER_MIXED_SELL_RECONCILED"), false, "Canonical LPR reconciliation facts must be validated by the LPR-owned strategy validator, not the generic infrastructure allowlist.")
  assert.equal(FACT_TYPES.includes("UNSUPPORTED"), false, "The generic fact allowlist must continue rejecting unsupported fact types.")
})
