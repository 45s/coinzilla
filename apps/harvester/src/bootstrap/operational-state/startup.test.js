import assert from "node:assert/strict"
import test from "node:test"
import { HARVESTER_EVENT_NAMES } from "../../application/events/event-names.js"
import { handleHarvesterUserDataStatus } from "../harvester-user-data-runtime.js"
import {
  publishInitialUserDataReadiness,
  startPendingUserDataRecovery,
  throwIfStartupCleanupFailed,
  selectOperationalStateFactsWhenRecoveryDisabled,
  verifyOperationalStateStore,
} from "./startup.js"

test("publishes initial user-data readiness only after startup preflight confirms readiness", () => {
  const events = []
  const eventPublisher = {
    publish: (event) => {
      events.push(event)
      return { ok: true }
    },
  }

  let lastReportedUserDataReady = false
  publishInitialUserDataReadiness({
    lastReportedUserDataReady,
    setLastReportedUserDataReady: (ready) => {
      lastReportedUserDataReady = ready
    },
    eventPublisher,
    brokerName: "binance",
    userDataState: {
      ready: true,
      status: "READY",
    },
  })

  assert.equal(events.length, 1, "A confirmed initial readiness state must publish one lifecycle event")
  assert.equal(lastReportedUserDataReady, true, "The startup publisher must record the readiness state it announced.")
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
  let lastReportedUserDataReady
  publishInitialUserDataReadiness({
    lastReportedUserDataReady,
    setLastReportedUserDataReady: (ready) => {
      lastReportedUserDataReady = ready
    },
    eventPublisher: {
      publish: (event) => events.push(event),
    },
    brokerName: "binance",
    userDataState: {
      ready: false,
      status: "CONNECTING",
    },
  })

  assert.equal(events.length, 0, "An unconfirmed readiness state must not publish a READY lifecycle event")
  assert.equal(lastReportedUserDataReady, false, "The initial closed state must be recorded to detect the later READY transition.")
})

test("does not publish startup readiness twice when a status callback wins the activation race", () => {
  const events = []
  const eventPublisher = {
    publish: (event) => {
      events.push(event)
      return { ok: true }
    },
  }
  const userDataState = {
    ready: false,
    status: "STARTUP_READINESS_AUDIT_PENDING",
  }
  let lastReportedUserDataReady = false

  handleHarvesterUserDataStatus({
    status: { type: "ready" },
    userDataState,
    now: () => 100,
    getLastReportedUserDataReady: () => lastReportedUserDataReady,
    setLastReportedUserDataReady: (ready) => {
      lastReportedUserDataReady = ready
    },
    handleUserDataStatusTransition: () => {
      userDataState.ready = true
      userDataState.status = "READY"
    },
    eventPublisher,
    brokerName: "binance",
    eventNames: HARVESTER_EVENT_NAMES,
    mapUserDataReadinessChangedData: (data) => ({
      ok: true,
      data,
    }),
    publishLifecycleEvent: ({ eventPublisher: publisher, eventName, dataResult }) => {
      publisher.publish({
        name: eventName,
        data: dataResult.data,
      })
    },
  })

  publishInitialUserDataReadiness({
    lastReportedUserDataReady,
    setLastReportedUserDataReady: (ready) => {
      lastReportedUserDataReady = ready
    },
    eventPublisher,
    brokerName: "binance",
    userDataState,
  })

  assert.equal(
    events.filter((event) => event.name === HARVESTER_EVENT_NAMES.USER_DATA_READINESS_CHANGED).length,
    1,
    "A readiness transition published by the user-data status callback must not be repeated by the post-activation startup publisher.",
  )
  assert.equal(lastReportedUserDataReady, true,
    "The shared readiness publication state must remain aligned with the already-published READY transition.")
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

function createRecoveryDisabledOrderFacts() {
  return [
    ["cg-order", "CG_coinGrabber", "cg-intent", "3"],
    ["lpr-order", "legacy-position-reducer", "lpr-intent", "4"],
  ].map(([clientOrderId, strategyId, factId, sequence]) => ({
    factType: "ORDER_SUBMISSION_INTENT",
    factId,
    runtimeSessionId: "old",
    sequence,
    data: {
      clientOrderId,
      strategyId,
    },
  }))
}

function createRecoveryDisabledFillFacts() {
  return [
    ["cg-order", "cg-fill", "5"],
    ["lpr-order", "lpr-fill", "6"],
  ].map(([clientOrderId, factId, sequence]) => ({
    factType: "EXECUTION_FILL_APPLIED",
    factId,
    runtimeSessionId: "old",
    sequence,
    data: {
      clientOrderId,
    },
  }))
}

function createRecoveryDisabledSelectionRecords() {
  return [
    {
      factType: "CONFIGURATION_BASELINE",
      factId: "baseline",
      runtimeSessionId: "old",
      sequence: "1",
      data: {},
    },
    {
      factType: "PROCESS_STARTED",
      factId: "started",
      runtimeSessionId: "old",
      sequence: "2",
      data: {},
    },
    ...createRecoveryDisabledOrderFacts(),
    ...createRecoveryDisabledFillFacts(),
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
      data: {
        scope: "ACCOUNT",
      },
    },
    {
      factType: "STRATEGY_MARKET_PAUSED",
      factId: "lpr-stop",
      runtimeSessionId: "old",
      sequence: "9",
      data: {
        strategyId: "legacy-position-reducer",
      },
    },
  ]
}

function createInvalidConservativeRecoveryHistory() {
  return [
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
}

function createVerifiedOperationalStateStore(records) {
  return {
    append: async () => ({ ok: true }),
    verify: async () => ({
      ok: true,
      data: {
        valid: true,
        durableWriteSupported: true,
      },
    }),
    readAll: async () => ({
      ok: true,
      data: {
        durableWriteSupported: true,
        records,
      },
    }),
  }
}

test("recovery-disabled startup excludes all previous-session strategy facts and preserves account safety facts", () => {
  const selected = selectOperationalStateFactsWhenRecoveryDisabled(
    createRecoveryDisabledSelectionRecords(),
  )

  assert.deepEqual(
    selected.map((record) => record.factId),
    ["baseline", "started", "account-blocker"],
    "Disabled process-restart recovery must not project prior-session LPR or Conservative orders, fills, accounting, market controls or cycles.",
  )
})

test("does not project historical Conservative recovery failures when recovery is disabled", async () => {
  const store = createVerifiedOperationalStateStore(
    createInvalidConservativeRecoveryHistory(),
  )

  const state = await verifyOperationalStateStore({
    operationalStateStore: store,
    recoveryEnabled: false,
  })

  assert.equal(state.previousProcessStarted, true)
  assert.equal(state.accountRecoverySnapshotRequired, false)
})
