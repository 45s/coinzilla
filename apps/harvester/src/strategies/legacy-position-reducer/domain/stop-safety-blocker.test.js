import assert from "node:assert/strict"
import test from "node:test"
import {
  isLegacyPositionReducerStopBlocker,
  LEGACY_POSITION_REDUCER_STOP_PRODUCER,
  LEGACY_POSITION_REDUCER_STOP_REASON,
  validateLegacyPositionReducerStopRaised,
  validateLegacyPositionReducerStopResolution,
} from "./stop-safety-blocker.js"
import { LegacyPositionReducerTransitionError, LEGACY_POSITION_REDUCER_TRANSITION_ERROR_CODES } from "./transition-error.js"

const historicalProducer = "RECOVERY_SELLER_STOP_WORKFLOW"
const historicalReason = "RECOVERY_SELLER_UNEXPECTED_CONDITION"

test("recognizes canonical and historical STOP facts only at the LPR compatibility boundary", () => {
  assert.equal(isLegacyPositionReducerStopBlocker({
    data: {
      producer: LEGACY_POSITION_REDUCER_STOP_PRODUCER,
      reason: LEGACY_POSITION_REDUCER_STOP_REASON,
    },
  }), true)
  assert.equal(isLegacyPositionReducerStopBlocker({
    data: {
      producer: historicalProducer,
      reason: historicalReason,
    },
  }), true)
  assert.equal(isLegacyPositionReducerStopBlocker({
    data: { reason: historicalReason },
  }), true)
  assert.equal(isLegacyPositionReducerStopBlocker({
    data: {
      producer: "USER_DATA_EVENT_HANDLER",
      reason: "USER_DATA_DISCONNECTED",
    },
  }), false)
})

test("new STOP facts require the canonical LPR producer and reason", () => {
  assert.doesNotThrow(() => validateLegacyPositionReducerStopRaised({
    producer: LEGACY_POSITION_REDUCER_STOP_PRODUCER,
    reason: LEGACY_POSITION_REDUCER_STOP_REASON,
  }))
  assert.doesNotThrow(() => validateLegacyPositionReducerStopRaised({
    producer: "USER_DATA_EVENT_HANDLER",
    reason: "USER_DATA_DISCONNECTED",
  }))
  assert.throws(() => validateLegacyPositionReducerStopRaised({
    producer: historicalProducer,
    reason: historicalReason,
  }), /historical.*read-only/i)
  assert.throws(() => validateLegacyPositionReducerStopRaised({
    producer: LEGACY_POSITION_REDUCER_STOP_PRODUCER,
    reason: "OTHER_REASON",
  }), /canonical blocker reason/i)
  assert.throws(() => validateLegacyPositionReducerStopRaised({
    producer: "USER_DATA_EVENT_HANDLER",
    reason: LEGACY_POSITION_REDUCER_STOP_REASON,
  }), /ambiguous producer provenance/i)
  assert.throws(() => validateLegacyPositionReducerStopRaised({
    producer: "USER_DATA_EVENT_HANDLER",
    reason: historicalReason,
  }), /ambiguous producer provenance/i)
  assert.throws(() => validateLegacyPositionReducerStopRaised({
    producer: "UNKNOWN_PRODUCER",
    reason: "OTHER_REASON",
  }), /canonical producer/i)
})

test("STOP resolution policy recognizes historical facts and rejects ambiguous provenance", () => {
  assert.equal(validateLegacyPositionReducerStopResolution({
    raisedFact: {
      data: {
        producer: LEGACY_POSITION_REDUCER_STOP_PRODUCER,
        reason: LEGACY_POSITION_REDUCER_STOP_REASON,
      },
    },
  }), true)
  assert.equal(validateLegacyPositionReducerStopResolution({
    raisedFact: {
      data: {
        producer: historicalProducer,
        reason: historicalReason,
      },
    },
  }), true)
  assert.equal(validateLegacyPositionReducerStopResolution({
    raisedFact: { data: { reason: historicalReason } },
  }), true)
  assert.equal(validateLegacyPositionReducerStopResolution({
    raisedFact: {
      data: {
        producer: "USER_DATA_EVENT_HANDLER",
        reason: "USER_DATA_DISCONNECTED",
      },
    },
  }), false)
  assert.throws(() => validateLegacyPositionReducerStopResolution({
    raisedFact: {
      data: {
        producer: "OTHER_PRODUCER",
        reason: historicalReason,
      },
    },
  }), /ambiguous producer provenance/i)
})


test("reports invalid LPR STOP facts as structured domain errors", () => {
  assert.throws(() => validateLegacyPositionReducerStopRaised({
    producer: "UNKNOWN_PRODUCER",
    reason: "OTHER_REASON",
  }), (error) => error instanceof LegacyPositionReducerTransitionError &&
    !(error instanceof TypeError) &&
    error.code === LEGACY_POSITION_REDUCER_TRANSITION_ERROR_CODES.STOP_RAISED_FACT_INVALID &&
    error.context.producer === "UNKNOWN_PRODUCER");
  assert.throws(() => validateLegacyPositionReducerStopResolution({
    raisedFact: {
      data: {
        producer: "OTHER_PRODUCER",
        reason: historicalReason,
      },
    },
  }), (error) => error instanceof LegacyPositionReducerTransitionError &&
    !(error instanceof TypeError) &&
    error.code === LEGACY_POSITION_REDUCER_TRANSITION_ERROR_CODES.STOP_RESOLUTION_PROVENANCE_AMBIGUOUS);
});
