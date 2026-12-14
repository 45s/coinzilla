import assert from "node:assert/strict"
import test from "node:test"
import { HARVESTER_EVENT_NAMES } from "../../application/events/event-names.js"
import {
  publishInitialUserDataReadiness,
  startPendingUserDataRecovery,
  throwIfStartupCleanupFailed,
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

test("does not project Conservative recovery history when the recovery component is disabled", async () => {
  const records = [
    {
      factType: "PROCESS_STARTED",
      runtimeSessionId: "previous-session",
      data: { tradingEnabled: true },
    },
    {
      factType: "EXECUTION_FILL_APPLIED",
      runtimeSessionId: "previous-session",
      data: { marketId: "binance:ADAUSDT", fillId: "fill-1" },
    },
    {
      factType: "RECOVERY_CYCLE_COMPLETED",
      runtimeSessionId: "previous-session",
      data: {
        marketId: "binance:ADAUSDT",
        appliedFillIds: [],
      },
    },
  ]
  const operationalStateStore = {
    append: async () => ({ ok: true, data: { durable: true } }),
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

  const result = await verifyOperationalStateStore({
    operationalStateStore,
    recoveryEnabled: false,
  })

  assert.equal(result.previousProcessStarted, true,
    "Disabled recovery must still read the verified process boundary so the new session can be identified.")
  assert.equal(result.accountRecoverySnapshotRequired, false,
    "Disabled recovery must not request an account-recovery snapshot from prior recovery facts.")
})
