import assert from "node:assert/strict"
import test from "node:test"

import {
  createStrategyBlocker,
  getParticipantSnapshot,
} from "./strategy-shutdown-participant-errors.js"

test("captures a strategy participant safety snapshot", () => {
  const snapshot = Object.freeze({
    status: "SAFE",
    markets: [],
  })
  assert.equal(getParticipantSnapshot({ getSafetySnapshot: () => snapshot }), snapshot)
})

test("turns a failed participant snapshot into safe diagnostic evidence", () => {
  const snapshot = getParticipantSnapshot({
    getSafetySnapshot() {
      throw new Error("snapshot unavailable")
    },
  })
  assert.equal(snapshot.status, "UNKNOWN")
  assert.equal(snapshot.error.message, "snapshot unavailable")
})

test("creates a blocker with strategy identity, status, reason and safety snapshot", () => {
  const snapshot = {
    status: "BLOCKED",
    markets: [{ symbol: "BTCUSDT" }],
  }
  const blocker = createStrategyBlocker({
    participant: {
      strategyId: "legacy-position-reducer",
      getSafetySnapshot: () => snapshot,
    },
    error: Object.assign(new Error("safety unproven"), {
      code: "STRATEGY_SHUTDOWN_SAFETY_UNPROVEN",
      status: "BLOCKED",
    }),
  })
  assert.equal(blocker.strategyId, "legacy-position-reducer")
  assert.equal(blocker.status, "BLOCKED")
  assert.equal(blocker.reason, "STRATEGY_SHUTDOWN_SAFETY_UNPROVEN")
  assert.equal(blocker.safetySnapshot, snapshot)
  assert.equal(blocker.markets, snapshot.markets)
})
