import assert from "node:assert/strict"
import test from "node:test"
import { HARVESTER_EVENT_NAMES } from "../../application/events/event-names.js"
import {
  publishInitialUserDataReadiness,
  startPendingUserDataRecovery,
  throwIfStartupCleanupFailed,
  selectOperationalStateFactsWhenRecoveryDisabled,
  verifyOperationalStateStore,
} from "./harvester-operational-state-startup.js"

test("publishes initial user-data readiness only after startup preflight confirms readiness", () => {
  const events = []
  const eventPublisher = {
    publish: (event) => {
      events.push(event)
      return { ok: true }
    },
  }

  publishInitialUserDataReadiness({
    lastReportedUserDataReady: true,
    eventPublisher,
    brokerName: "binance",
    userDataState: {
      status: "READY",
    },
  })

  assert.equal(events.length, 1, "A confirmed initial readiness state must publish one lifecycle event")
  assert.equal(
    events[0].name,
    HARVESTER_EVENT_NAMES.USER_DATA_READINESS_CHANGED,
    "The readiness event must use the canonical event name",
  )
  assert.deepEqual(
    events[0].data,
    {
      broker: "binance",
      ready: true,
      status: "READY",
      trigger: "startup-preflight-completed",
    },
    "The readiness event must preserve its canonical startup evidence",
  )
})

test("does not publish initial readiness when startup preflight did not confirm it", () => {
  const events = []
  publishInitialUserDataReadiness({
    lastReportedUserDataReady: false,
    eventPublisher: {
      publish: (event) => events.push(event),
    },
    brokerName: "binance",
    userDataState: {
      status: "CONNECTING",
    },
  })

  assert.equal(events.length, 0, "An unconfirmed readiness state must not publish a READY lifecycle event")
})

test("starts pending user-data recovery exactly when the state marks it pending", () => {
  let starts = 0
  const startUserDataRecovery = () => {
    starts += 1
  }

  startPendingUserDataRecovery({
    userDataState: {
      pendingRecovery: false,
    },
    startUserDataRecovery,
  })
  assert.equal(starts, 0, "Recovery must not start when no recovery work is pending")

  startPendingUserDataRecovery({
    userDataState: {
      pendingRecovery: true,
    },
    startUserDataRecovery,
  })
  assert.equal(starts, 1, "Pending user-data recovery must be started exactly once")
})

test("preserves startup and cleanup errors when startup cleanup is incomplete", () => {
  const startupError = new Error("startup failed")
  const cleanupError = new Error("broker cleanup failed")

  assert.throws(
    () => throwIfStartupCleanupFailed({
      error: startupError,
      cleanupErrors: [cleanupError],
    }),
    (error) => error instanceof AggregateError &&
      error.cause === startupError &&
      error.errors[1] === cleanupError,
    "Incomplete startup cleanup must retain both the original and cleanup failures",
  )
  assert.doesNotThrow(
    () => throwIfStartupCleanupFailed({
      error: startupError,
      cleanupErrors: [],
    }),
    "Successful cleanup must not replace the original startup failure",
  )
})

test("recovery-disabled startup excludes Conservative history but preserves LPR and account safety facts", () => {
  const records = [
    { factType: "CONFIGURATION_BASELINE", factId: "baseline", runtimeSessionId: "old", sequence: "1", data: {} },
    { factType: "PROCESS_STARTED", factId: "started", runtimeSessionId: "old", sequence: "2", data: {} },
    {
      factType: "ORDER_SUBMISSION_INTENT",
      factId: "cg-intent",
      runtimeSessionId: "old",
      sequence: "3",
      data: { clientOrderId: "cg-order", strategyId: "CG_coinGrabber" },
    },
    {
      factType: "ORDER_SUBMISSION_INTENT",
      factId: "lpr-intent",
      runtimeSessionId: "old",
      sequence: "4",
      data: { clientOrderId: "lpr-order", strategyId: "legacy-position-reducer" },
    },
    {
      factType: "EXECUTION_FILL_APPLIED",
      factId: "cg-fill",
      runtimeSessionId: "old",
      sequence: "5",
      data: { clientOrderId: "cg-order" },
    },
    {
      factType: "EXECUTION_FILL_APPLIED",
      factId: "lpr-fill",
      runtimeSessionId: "old",
      sequence: "6",
      data: { clientOrderId: "lpr-order" },
    },
    {
      factType: "RECOVERY_CYCLE_COMPLETED",
      factId: "recovery-cycle",
      runtimeSessionId: "old",
      sequence: "7",
      data: {},
    },
    {
      factType: "SAFETY_BLOCKER_RAISED",
      factId: "account-blocker",
      runtimeSessionId: "old",
      sequence: "8",
      data: { scope: "ACCOUNT" },
    },
    {
      factType: "STRATEGY_MARKET_PAUSED",
      factId: "lpr-stop",
      runtimeSessionId: "old",
      sequence: "9",
      data: { strategyId: "legacy-position-reducer" },
    },
  ]

  const selected = selectOperationalStateFactsWhenRecoveryDisabled(records)

  assert.deepEqual(
    selected.map((record) => record.factId),
    ["baseline", "started", "lpr-intent", "lpr-fill", "account-blocker", "lpr-stop"],
    "Disabled Conservative recovery must not replay its prior orders/fills/cycles, while retaining process, LPR and account-safety facts.",
  )
})


test("does not project historical Conservative recovery failures when the recovery component is disabled", async () => {
  const records = [
    {
      factId: "baseline",
      factType: "CONFIGURATION_BASELINE",
      runtimeSessionId: "previous-session",
      sequence: "1",
      data: {
        schemaVersion: 1,
        fingerprint: "a".repeat(64),
        strategyName: "CG_coinGrabber",
        markets: ["ADAUSDT"],
      },
    },
    {
      factId: "started",
      factType: "PROCESS_STARTED",
      runtimeSessionId: "previous-session",
      sequence: "2",
      data: {
        configurationFingerprint: "a".repeat(64),
        strategyName: "CG_coinGrabber",
        markets: ["ADAUSDT"],
        tradingEnabled: true,
      },
    },
    {
      factId: "conservative-sell-fill",
      factType: "EXECUTION_FILL_APPLIED",
      runtimeSessionId: "previous-session",
      sequence: "3",
      data: {
        clientOrderId: "old-conservative-sell",
        fillId: "old-fill",
        symbol: "ZROUSDT",
      },
    },
    {
      factId: "conservative-cycle",
      factType: "RECOVERY_CYCLE_COMPLETED",
      runtimeSessionId: "previous-session",
      sequence: "4",
      data: {},
    },
  ]
  const store = {
    append: async () => ({ ok: true }),
    verify: async () => ({
      ok: true,
      data: { valid: true, durableWriteSupported: true },
    }),
    readAll: async () => ({
      ok: true,
      data: { durableWriteSupported: true, records },
    }),
  }

  const state = await verifyOperationalStateStore({
    operationalStateStore: store,
    recoveryEnabled: false,
  })

  assert.equal(state.previousProcessStarted, true)
  assert.equal(state.accountRecoverySnapshotRequired, false)
})
