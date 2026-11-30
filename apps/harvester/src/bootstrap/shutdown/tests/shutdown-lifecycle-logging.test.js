import assert from "node:assert/strict"
import nodeTest from "node:test"

import { createShutdownHandler } from "../create-shutdown-handler.js"

const test = (...args) => {
  const [name, ...testArgs] = args
  return nodeTest(`[shutdown-lifecycle-logging.test.js] ${name}`, { timeout: 30_000 }, ...testArgs)
}

test("logs correlated start and terminal outcome for every lifecycle step", async () => {
  const records = []
  const state = {
    stopped: false,
    ready: true,
    status: "READY",
    eventQueue: Promise.resolve(),
    intakeStopped: false,
    marketIntakeStopped: false,
  }
  const logger = {
    debug: (entry) => records.push({
      level: "debug",
      ...entry,
    }),
    system: (entry) => records.push({
      level: "system",
      ...entry,
    }),
    error: (entry) => records.push({
      level: "error",
      ...entry,
    }),
  }
  const stop = createShutdownHandler({
    state,
    logger,
    runtimeSessionId: "shutdown-log-test-session",
    tradingEnabled: false,
    getTradingEngine: () => undefined,
    getUserDataSubscription: () => undefined,
    subscriptions: [],
    bookSubscriptions: [],
    marketPriceIntake: new Map(),
    stopMarketIntake: async () => [],
    stopUserDataIntake: async () => [],
    disconnectBroker: async () => [],
  })

  const result = await stop()

  assert.equal(result.status, "STOPPED", "The logging contract must not change the shutdown outcome.")
  const stepNames = [
    "BEGIN_SHUTDOWN",
    "CREATE_SHUTDOWN_CONTEXT",
    "PROVE_STRATEGY_SAFETY",
    "QUIESCE_MARKET_INTAKE",
    "STOP_MARKET_INTAKE",
    "STOP_USER_DATA_INTAKE",
    "FLUSH_JOURNAL",
    "STOP_OPERATOR_CONTROL",
    "DISCONNECT_BROKER",
    "FINALIZE_SHUTDOWN",
  ]
  for (const shutdownStep of stepNames) {
    const stepRecords = records.filter((record) => record.shutdownStep === shutdownStep)
    assert.equal(stepRecords.length, 2, `Lifecycle step ${shutdownStep} must emit exactly one STARTED and one terminal record.`)
    assert.deepEqual(
      stepRecords.map((record) => record.stepStatus),
      ["STARTED", "COMPLETED"],
      `Lifecycle step ${shutdownStep} must have an ordered start and completion record.`,
    )
    assert.ok(
      stepRecords.every((record) =>
        record.operation === "harvester-shutdown-step"
        && record.shutdownCorrelationId === "shutdown-log-test-session"
        && Number.isFinite(record.elapsedMs)),
      `Lifecycle step ${shutdownStep} must include stable operation, correlation and elapsed-time fields.`,
    )
  }
})

test("logs the owning lifecycle step as failed and preserves the original error", async () => {
  const records = []
  const failure = new Error("synthetic market-intake failure")
  const state = {
    stopped: false,
    ready: true,
    status: "READY",
    eventQueue: Promise.resolve(),
    intakeStopped: false,
    marketIntakeStopped: false,
  }
  const logger = {
    debug: (entry) => records.push({
      level: "debug",
      ...entry,
    }),
    system: (entry) => records.push({
      level: "system",
      ...entry,
    }),
    error: (entry) => records.push({
      level: "error",
      ...entry,
    }),
  }
  const stop = createShutdownHandler({
    state,
    logger,
    runtimeSessionId: "shutdown-log-failure-session",
    tradingEnabled: false,
    getTradingEngine: () => undefined,
    getUserDataSubscription: () => undefined,
    subscriptions: [],
    bookSubscriptions: [],
    marketPriceIntake: new Map(),
    stopMarketIntake: async () => [failure],
    stopUserDataIntake: async () => [],
    disconnectBroker: async () => [],
  })

  await assert.rejects(stop(), (error) => error instanceof AggregateError)

  const failedStep = records.find((record) =>
    record.shutdownStep === "STOP_MARKET_INTAKE" && record.stepStatus === "FAILED")
  assert.ok(failedStep, "A failed market-intake shutdown step must emit one FAILED lifecycle record.")
  assert.equal(failedStep.failureCode, failure.code ?? failure.name, "The failure record must retain a stable failure identity.")
  assert.equal(failedStep.shutdownCorrelationId, "shutdown-log-failure-session", "The failure record must retain shutdown correlation.")
  assert.equal(state.status, "SHUTDOWN_INCOMPLETE", "A logged failure must remain fail-closed.")
})
