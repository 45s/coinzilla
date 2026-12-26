import assert from "node:assert/strict"
import test from "node:test"
import { SystemCustomError } from "@coinzilla/utils"
import {
  createStrategyShutdownError,
  createParticipantResultError,
} from "./strategy-shutdown-participant-errors.js"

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


test("returns no snapshot when a participant does not expose one", () => {
  assert.equal(getParticipantSnapshot({}), undefined)
})

test("classifies safety-unproven reasons as blocked and summarizes nested causes", () => {
  const nested = Object.assign(new Error("nested failure"), {
    code: "NESTED_FAILURE",
    blockers: ["ORDER_UNKNOWN"],
  })
  const cause = Object.assign(new Error("participant failed"), {
    errors: [nested],
  })
  const blocker = createStrategyBlocker({
    participant: {
      strategyId: "legacy-position-reducer",
      getSafetySnapshot: () => ({ status: "BLOCKED" }),
    },
    error: Object.assign(new Error("safety unproven"), { cause }),
    reason: "STRATEGY_SHUTDOWN_SAFETY_UNPROVEN",
  })

  assert.equal(blocker.status, "BLOCKED")
  assert.equal(blocker.cause.message, "participant failed")
  assert.equal(blocker.cause.errors[0].code, "NESTED_FAILURE")
  assert.deepEqual(blocker.cause.errors[0].blockers, ["ORDER_UNKNOWN"])
})

test("classifies ordinary participant failures as failed", () => {
  const blocker = createStrategyBlocker({
    participant: {},
    error: new Error("ordinary failure"),
  })
  assert.equal(blocker.status, "FAILED")
  assert.equal(blocker.strategyId, "UNKNOWN_STRATEGY")
  assert.deepEqual(blocker.markets, [])
})


test("uses typed shutdown errors with bounded scalar diagnostics and preserved causes", () => {
  const strategyBlockers = [{ strategyId: "coin-grabber-conservative" }]
  const aggregate = createStrategyShutdownError({
    message: "strategy shutdown incomplete",
    code: "STRATEGY_SHUTDOWN_SAFETY_UNPROVEN",
    strategyBlockers,
    pendingOperations: [],
    shutdownRequestedAt: 100,
    now: () => 125,
  })
  assert.ok(aggregate instanceof SystemCustomError)
  assert.equal(aggregate.name, "StrategyShutdownError")
  assert.equal(aggregate.context.strategyBlockerCount, 1)
  assert.equal(aggregate.shutdownDiagnostics.elapsedMs, 25)
  assert.equal(aggregate.strategyBlockers, strategyBlockers)

  const cause = new Error("participant failure")
  const participantError = createParticipantResultError({
    participant: { strategyId: "coin-grabber-conservative" },
    result: { errors: [cause] },
  })
  assert.ok(participantError instanceof SystemCustomError)
  assert.equal(participantError.cause, cause)
  assert.equal(participantError.code, "STRATEGY_SHUTDOWN_SAFETY_UNPROVEN")
})
