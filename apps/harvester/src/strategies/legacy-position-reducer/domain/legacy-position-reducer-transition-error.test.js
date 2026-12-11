import assert from "node:assert/strict"
import { test } from "node:test"

import {
  LEGACY_POSITION_REDUCER_TRANSITION_ERROR_CODES,
  LegacyPositionReducerStopAcknowledgementError,
  LegacyPositionReducerTransitionError,
} from "./legacy-position-reducer-transition-error.js"

test("Legacy Position Reducer transition errors preserve stable codes and safe diagnostic context", () => {
  const cause = new Error("canonical history unavailable")
  const error = new LegacyPositionReducerTransitionError({
    message: "UNKNOWN Legacy Position Reducer SELL could not be reconciled",
    code: LEGACY_POSITION_REDUCER_TRANSITION_ERROR_CODES.SELL_UNKNOWN_RECONCILIATION_UNAVAILABLE,
    symbol: "ADAUSDT",
    stage: "RS_SELL_UNKNOWN_RECONCILIATION",
    operation: "reconcileUnknownActiveLegacyPositionReducerSell",
    context: { clientOrderId: "rs-sell-1" },
    cause,
    retryable: false,
  })

  assert.equal(error.code, LEGACY_POSITION_REDUCER_TRANSITION_ERROR_CODES.SELL_UNKNOWN_RECONCILIATION_UNAVAILABLE, "Unknown-order reconciliation failures must expose their stable domain code.")
  assert.equal(error.context.marketSymbol, "ADAUSDT", "Diagnostics must identify the affected public market symbol.")
  assert.equal(error.context.stage, "RS_SELL_UNKNOWN_RECONCILIATION", "Diagnostics must preserve the failing Legacy Position Reducer transition stage.")
  assert.equal(error.context.operation, "reconcileUnknownActiveLegacyPositionReducerSell", "Diagnostics must identify the exact operation that failed.")
  assert.equal(error.context.clientOrderId, "rs-sell-1", "Diagnostics must retain the public client order identity.")
  assert.equal(error.cause, cause, "The underlying canonical-history failure must remain available as the cause.")
  assert.equal(error.retryable, false, "Ownership-integrity failures must not be retried as if the order were safe.")
})

test("Legacy Position Reducer STOP acknowledgement errors expose their stable failure identity", () => {
  const error = new LegacyPositionReducerStopAcknowledgementError({
    symbol: "ADAUSDT",
    cause: new Error("durable STOP write failed"),
  })

  assert.equal(error.code, LEGACY_POSITION_REDUCER_TRANSITION_ERROR_CODES.STOP_ACKNOWLEDGEMENT_NOT_DURABLE, "A non-durable STOP must have a stable failure code.")
  assert.equal(error.context.marketSymbol, "ADAUSDT", "The STOP failure must identify the affected public market symbol.")
  assert.equal(error.context.stage, "RS_SELL_TARGET_STOP", "STOP acknowledgement failures must identify the STOP stage.")
  assert.equal(error.context.operation, "latchLegacyPositionReducerStop", "STOP acknowledgement failures must identify the durable latch operation.")
  assert.equal(error.retryable, false, "A missing durable STOP acknowledgement is not a safe automatic retry.")
  assert.equal(error.cause.message, "durable STOP write failed", "The original durable-write failure must not be discarded.")
})

test("Legacy Position Reducer transition errors reject unregistered failure codes", () => {
  assert.throws(() => new LegacyPositionReducerTransitionError({
    message: "unregistered failure",
    code: "HARVESTER_RS_UNKNOWN_CODE",
  }), /code/, "Unknown transition error codes must be rejected instead of silently entering the failure vocabulary.")
})
