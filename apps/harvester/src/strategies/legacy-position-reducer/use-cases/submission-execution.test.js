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

  await assert.rejects(
    submit({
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
    }),
    (error) => error instanceof LegacyPositionReducerTransitionError &&
      error.code === LEGACY_POSITION_REDUCER_TRANSITION_ERROR_CODES.SUBMISSION_ACTION_INVALID,
    "An LPR side/purpose mismatch must use the stable LPR domain error and stop before execution.",
  )
  assert.equal(executionCalls, 0, "Invalid LPR action ownership must be rejected before the shared executor can run.")
})
