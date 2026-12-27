import assert from "node:assert/strict"
import test from "node:test"
import {
  validateLegacyPositionReducerStopRaisedFact,
  rejectLegacyPositionReducerHistoricalMixedSellAppend,
} from "./validate-strategy-facts.js"

test("accepts the canonical LPR STOP blocker on append and replay", () => {
  const canonicalData = {
    producer: "LEGACY_POSITION_REDUCER_STOP_WORKFLOW",
    reason: "LEGACY_POSITION_REDUCER_UNEXPECTED_CONDITION",
  }

  assert.doesNotThrow(
    () => validateLegacyPositionReducerStopRaisedFact({ canonicalData,
operation: "append" }),
    "The LPR-owned STOP producer may append its canonical blocker reason.",
  )
  assert.doesNotThrow(
    () => validateLegacyPositionReducerStopRaisedFact({ canonicalData,
operation: "read" }),
    "The LPR-owned canonical STOP blocker remains valid during replay.",
  )
})

test("rejects ambiguous persisted LPR STOP provenance with its stable strategy error", () => {
  assert.throws(
    () => validateLegacyPositionReducerStopRaisedFact({
      canonicalData: {
        producer: "USER_DATA_EVENT_HANDLER",
        reason: "LEGACY_POSITION_REDUCER_UNEXPECTED_CONDITION",
      },
      operation: "read",
    }),
    (error) => error.code === "LEGACY_POSITION_REDUCER_STOP_RAISED_FACT_INVALID",
    "A persisted LPR STOP reason with ambiguous producer ownership must fail closed with the stable LPR code.",
  )
})

test("keeps historical mixed-SELL fact identifiers read-only", () => {
  assert.doesNotThrow(
    () => rejectLegacyPositionReducerHistoricalMixedSellAppend({
      factType: "RECOVERY_SELLER_MIXED_SELL_RECONCILED",
      operation: "read",
    }),
    "The historical mixed-SELL identifier remains readable for compatibility.",
  )
  assert.throws(
    () => rejectLegacyPositionReducerHistoricalMixedSellAppend({
      factType: "RECOVERY_SELLER_MIXED_SELL_RECONCILED",
      operation: "append",
    }),
    (error) => error.code === "LEGACY_POSITION_REDUCER_ACCOUNTING_RECONCILIATION_INVALID",
    "New writes must use the canonical LPR mixed-SELL fact identifier.",
  )
})
