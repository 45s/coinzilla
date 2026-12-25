import assert from "node:assert/strict"
import test from "node:test"
import { SystemCustomError } from "@coinzilla/utils"
import {
  LEGACY_POSITION_REDUCER_ACCOUNTING_ERROR_CODES,
  LegacyPositionReducerAccountingError,
} from "./accounting-error.js"

test("exposes a stable component-owned code, safe context and original cause", () => {
  const cause = new Error("storage append failed")
  const error = new LegacyPositionReducerAccountingError({
    code: LEGACY_POSITION_REDUCER_ACCOUNTING_ERROR_CODES.DURABLE_FACT_COMMIT_FAILED,
    message: "Legacy Position Reducer mixed-SELL reconciliation could not be durably committed",
    context: {
      marketId: "binance:BTCUSDT",
      cycleId: "lpr-cycle-1",
      sellOrderClientId: "lpr-sell-1",
    },
    cause,
  })

  assert.ok(error instanceof SystemCustomError, "Legacy Position Reducer accounting failures must use the shared structured-error base.")
  assert.equal(error.name, "LegacyPositionReducerAccountingError", "The error name must identify its owning component.")
  assert.equal(error.code, "RS_MIXED_SELL_DURABLE_FACT_COMMIT_FAILED", "The stable code must distinguish durable commit failure.")
  assert.equal(error.context.cycleId, "lpr-cycle-1", "The safe context must identify the affected cycle.")
  assert.equal(error.cause, cause, "The original storage failure must remain available as the native cause.")
})

test("rejects unknown Legacy Position Reducer accounting error codes", () => {
  assert.throws(
    () => new LegacyPositionReducerAccountingError({
      code: "UNOWNED_ERROR_CODE",
      message: "invalid error code",
    }),
    /one of/,
    "The component must not emit unstable or unowned error codes.",
  )
})

test("uses the canonical LPR error-code registry while preserving stable persisted RS codes", () => {
  assert.equal(
    LEGACY_POSITION_REDUCER_ACCOUNTING_ERROR_CODES.DURABLE_FACT_COMMIT_FAILED,
    "RS_MIXED_SELL_DURABLE_FACT_COMMIT_FAILED",
    "Historical persisted error values remain stable without exposing a legacy strategy API.",
  )
})

test("registers stable ownership and reservation failure codes", () => {
  const cases = [
    [LEGACY_POSITION_REDUCER_ACCOUNTING_ERROR_CODES.OWNERSHIP_MISSING, "RS_MIXED_SELL_OWNERSHIP_MISSING"],
    [LEGACY_POSITION_REDUCER_ACCOUNTING_ERROR_CODES.RECONCILIATION_MISSING, "RS_MIXED_SELL_RECONCILIATION_MISSING"],
    [LEGACY_POSITION_REDUCER_ACCOUNTING_ERROR_CODES.RESERVATION_CONFLICT, "RS_MIXED_SELL_RESERVATION_CONFLICT"],
    [LEGACY_POSITION_REDUCER_ACCOUNTING_ERROR_CODES.RESERVATION_MISSING, "RS_MIXED_SELL_RESERVATION_MISSING"],
  ]

  for (const [code, expected] of cases) {
    const error = new LegacyPositionReducerAccountingError({
      code,
      message: "Legacy Position Reducer ownership or reservation boundary failed",
    })
    assert.equal(error.code, expected, `The accounting code ${expected} must be registered and constructible.`)
  }
})

test("constructs a canonical accounting error from a registered reason and rejects an unknown reason", async () => {
  const { createLegacyPositionReducerAccountingError } = await import("./accounting-error.js")
  const error = createLegacyPositionReducerAccountingError({
    reason: "OWNERSHIP_MISSING",
    message: "Legacy Position Reducer ownership is missing",
  })
  assert.equal(error.code, LEGACY_POSITION_REDUCER_ACCOUNTING_ERROR_CODES.OWNERSHIP_MISSING,
    "The reason factory must map registered reasons to stable component-owned codes.")
  assert.throws(() => createLegacyPositionReducerAccountingError({
    reason: "NOT_REGISTERED",
    message: "Unknown reason",
  }), /Unknown Legacy Position Reducer accounting error reason/,
  "Unknown reasons must not create unregistered persisted error codes.")
})


test("preserves the original cause through the registered accounting error factory", async () => {
  const { createLegacyPositionReducerAccountingError } = await import("./accounting-error.js")
  const cause = new Error("durable ownership record unavailable")
  const error = createLegacyPositionReducerAccountingError({
    reason: "OWNERSHIP_MISSING",
    message: "Legacy Position Reducer ownership is missing",
    cause,
  })

  assert.ok(
    error instanceof LegacyPositionReducerAccountingError,
    "The reason factory must return the typed component-owned accounting error.",
  )
  assert.equal(
    error.cause,
    cause,
    "The reason factory must preserve the original failure as the native cause.",
  )
})
