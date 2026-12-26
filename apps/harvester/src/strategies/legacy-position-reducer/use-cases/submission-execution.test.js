import assert from "node:assert/strict"
import test from "node:test"

import {
  LEGACY_POSITION_REDUCER_TRANSITION_ERROR_CODES,
  LegacyPositionReducerTransitionError,
} from "../domain/transition-error.js"
import { createLegacyPositionReducerSubmissionHandler } from "./submission-execution.js"

test("rejects a malformed LPR action with a typed domain failure before execution", async () => {
  let executionCalls = 0
  const submit = createLegacyPositionReducerSubmissionHandler({
    execute: async () => {
      executionCalls += 1
      return {
        ok: true,
        data: {
          submittedOrders: [],
        },
      }
    },
  })

  const result = await submit({
    lifecycleDecision: {
      outcome: "SUBMIT",
    },
    action: {
      side: "BUY",
      purpose: "RECOVERY_SELL",
      positionId: "position-1",
      cycleId: "cycle-1",
    },
    marketMetadata: {
      market: {
        symbol: "ZROUSDT",
      },
    },
  })

  assert.equal(result.ok, false, "An invalid LPR action must return a failed submission result.")
  assert.ok(result.errors[0] instanceof LegacyPositionReducerTransitionError,
    "An LPR-owned action contract failure must preserve its typed domain error.")
  assert.equal(result.errors[0].code, LEGACY_POSITION_REDUCER_TRANSITION_ERROR_CODES.SUBMISSION_ACTION_INVALID,
    "The action contract failure must expose its stable machine-readable code.")
  assert.equal(executionCalls, 0, "Invalid LPR action ownership must be rejected before the shared executor can run.")
})
