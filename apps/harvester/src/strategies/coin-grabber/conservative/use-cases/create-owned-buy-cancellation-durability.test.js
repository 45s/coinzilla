import assert from "node:assert/strict"
import test from "node:test"
import { CONSERVATIVE_DURABLE_INTENT_ERROR_CODES } from "./durable-intent-publication-error.js"
import { createConservativeOrderCancellationCommand } from "./create-owned-buy-cancellation-durability.js"

test("blocks broker cancellation and logs a typed failure when Operational State intent is not durable", async () => {
  const cause = new Error("Operational State intent write failed")
  const logs = []
  let brokerCalls = 0
  const command = createConservativeOrderCancellationCommand({
    dependencies: {
      broker: {
        cancelOrder: async () => {
          brokerCalls += 1
          return { ok: true }
        },
      },
      onOperationalStateCancellationIntent: async () => ({
        ok: false,
        errors: [cause],
      }),
      onOperationalStateCancellationOutcome: async () => ({
        ok: true,
        data: { durable: true },
      }),
      logger: { error: (record) => logs.push(record) },
    },
    state: {},
  })

  const result = await command({
    order: {
      market: { symbol: "ADAUSDT" },
      side: "BUY",
      clientOrderId: "shutdown-buy-1",
      brokerOrderId: "broker-buy-1",
    },
    reason: "PROCESS_SHUTDOWN",
  })

  assert.equal(result.ok, false, "A non-durable Operational State intent must block the broker operation.")
  assert.equal(result.errors[0].code, CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.OPERATIONAL_STATE_INTENT_NOT_DURABLE, "The failure must use the stable custom error code.")
  assert.equal(result.errors[0].cause, cause, "The original persistence error must remain the native cause.")
  assert.equal(result.reasonCode, "SHUTDOWN_BUY_CANCEL_INTENT_NOT_DURABLE", "The result must expose the exact shutdown decision reason.")
  assert.equal(brokerCalls, 0, "The broker cancellation API must not be called before durable intent acknowledgement.")
  assert.equal(logs.length, 1, "The durability boundary must emit one structured failure.")
})

test("retains both broker and Operational State errors when cancellation outcome persistence fails", async () => {
  const brokerCause = new Error("broker cancellation timed out")
  const persistenceCause = new Error("Operational State outcome write failed")
  const command = createConservativeOrderCancellationCommand({
    dependencies: {
      broker: {
        cancelOrder: async () => { throw brokerCause },
      },
      onOperationalStateCancellationIntent: async () => ({
        ok: true,
        data: { durable: true },
      }),
      onOperationalStateCancellationOutcome: async () => { throw persistenceCause },
      logger: { error() {} },
    },
    state: {
      strategySafetyPauseCancellationInProgress: new Set(),
      strategySafetyPauseStatuses: new Map(),
      paused: new Set(),
      durablePausedMarkets: new Set(),
    },
  })

  const result = await command({
    order: {
      market: {
        symbol: "ADAUSDT",
        id: "ada-usdt",
      },
      side: "BUY",
      clientOrderId: "shutdown-buy-2",
      brokerOrderId: "broker-buy-2",
    },
    reason: "PROCESS_SHUTDOWN",
  })

  assert.equal(result.ok, false)
  assert.equal(result.errors.length, 2, "Both broker and persistence failures must be retained.")
  assert.equal(result.errors[0].cause, brokerCause)
  assert.equal(result.errors[0].code, CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.BROKER_CANCELLATION_FAILED)
  assert.equal(result.errors[1].cause, persistenceCause)
  assert.equal(result.errors[1].code, CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.OPERATIONAL_STATE_OUTCOME_PERSISTENCE_FAILED)
  assert.equal(result.reasonCode, "SHUTDOWN_BUY_CANCEL_OUTCOME_NOT_DURABLE")
  assert.match(result.errors[0].explanation, /^REASON: /)
  assert.match(result.errors[1].explanation, /^REASON: /)
})

test("fails closed when the Operational State cancellation-intent port is missing", async () => {
  let brokerCalls = 0
  const command = createConservativeOrderCancellationCommand({
    dependencies: {
      broker: { cancelOrder: async () => { brokerCalls += 1; return { ok: true } } },
      logger: { error() {} },
    },
    state: {},
  })

  const result = await command({
    order: {
      market: { symbol: "ADAUSDT" },
      side: "BUY",
      clientOrderId: "shutdown-buy-missing-intent",
      brokerOrderId: "broker-buy-missing-intent",
    },
    reason: "PROCESS_SHUTDOWN",
  })

  assert.equal(result.ok, false)
  assert.equal(result.errors[0].code, CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.OPERATIONAL_STATE_INTENT_NOT_DURABLE)
  assert.equal(result.reasonCode, "SHUTDOWN_BUY_CANCEL_INTENT_NOT_DURABLE")
  assert.match(result.explanation, /^REASON: /)
  assert.equal(brokerCalls, 0, "A missing durable-intent port must never permit broker cancellation.")
})

test("retains broker uncertainty when the Operational State outcome port is missing", async () => {
  const brokerCause = new Error("broker cancellation timed out")
  const command = createConservativeOrderCancellationCommand({
    dependencies: {
      broker: { cancelOrder: async () => { throw brokerCause } },
      onOperationalStateCancellationIntent: async () => ({
        ok: true,
        data: { durable: true },
      }),
      logger: { error() {} },
    },
    state: {
      strategySafetyPauseCancellationInProgress: new Set(),
      strategySafetyPauseStatuses: new Map(),
      paused: new Set(),
      durablePausedMarkets: new Set(),
    },
  })

  const result = await command({
    order: {
      market: { symbol: "ADAUSDT" },
      side: "BUY",
      clientOrderId: "shutdown-buy-missing-outcome",
      brokerOrderId: "broker-buy-missing-outcome",
    },
    reason: "PROCESS_SHUTDOWN",
  })

  assert.equal(result.ok, false)
  assert.equal(result.errors.length, 2)
  assert.equal(result.errors[0].cause, brokerCause)
  assert.equal(result.errors[0].code, CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.BROKER_CANCELLATION_FAILED)
  assert.equal(result.errors[1].code, CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.OPERATIONAL_STATE_OUTCOME_NOT_DURABLE)
  assert.equal(result.reasonCode, "SHUTDOWN_BUY_CANCEL_OUTCOME_NOT_DURABLE")
  assert.match(result.errors[1].explanation, /^REASON: /)
})

test("retains safety-pause publication and outcome persistence failures before broker I/O", async () => {
  const pauseCause = new Error("strategy pause event publication failed")
  const persistenceCause = new Error("Operational State NOT_SENT outcome write failed")
  let brokerCalls = 0
  const command = createConservativeOrderCancellationCommand({
    dependencies: {
      broker: {
        cancelOrder: async () => { brokerCalls += 1; return { ok: true } },
      },
      eventPublisher: {
        publish: async () => { throw pauseCause },
      },
      onOperationalStateCancellationIntent: async () => ({
        ok: true,
        data: { durable: true },
      }),
      onOperationalStateCancellationOutcome: async () => { throw persistenceCause },
      logger: { error() {} },
    },
    state: {
      strategySafetyPauseCancellationInProgress: new Set(["ADAUSDT"]),
      strategySafetyPauseStatuses: new Map([["ADAUSDT", {
        reason: "SHUTDOWN",
        status: "CANCELLING",
        pauseFactPersisted: true,
        pauseEventPublished: false,
      }]]),
      paused: new Set(),
      durablePausedMarkets: new Set(),
    },
  })

  const result = await command({
    order: {
      market: {
        symbol: "ADAUSDT",
        id: "ada-usdt",
      },
      side: "BUY",
      clientOrderId: "shutdown-buy-pause-outcome",
      brokerOrderId: "broker-buy-pause-outcome",
    },
    reason: "STRATEGY_SAFETY_PAUSE",
  })

  assert.equal(result.ok, false)
  assert.equal(result.errors.length, 2)
  assert.equal(result.errors[0].cause, pauseCause)
  assert.equal(result.errors[0].code, CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.SAFETY_PAUSE_EVENT_PUBLICATION_FAILED)
  assert.equal(result.errors[1].cause, persistenceCause)
  assert.equal(result.errors[1].code, CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.OPERATIONAL_STATE_OUTCOME_PERSISTENCE_FAILED)
  assert.equal(result.reasonCode, "STRATEGY_SAFETY_PAUSE_BUY_CANCEL_OUTCOME_NOT_DURABLE")
  assert.equal(brokerCalls, 0, "A failed safety-pause boundary must never reach broker cancellation.")
})
