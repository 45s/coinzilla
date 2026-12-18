import assert from "node:assert/strict"
import nodeTest from "node:test"

import { createShutdownHandler } from "./create-shutdown-handler.js"

const test = (...args) => {
  const [name, ...testArgs] = args
  return nodeTest(
    `[shutdown-lifecycle-logging.test.js] ${name}`,
    { timeout: 30_000 },
    ...testArgs,
  )
}

function createShutdownLoggingFixture({
  runtimeSessionId,
  stopMarketIntake = async () => [],
} = {}) {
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
    runtimeSessionId,
    tradingEnabled: false,
    getTradingEngine: () => undefined,
    getUserDataSubscription: () => undefined,
    subscriptions: [],
    bookSubscriptions: [],
    marketPriceIntake: new Map(),
    stopMarketIntake,
    stopUserDataIntake: async () => [],
    disconnectBroker: async () => [],
  })
  return {
    records,
    state,
    stop,
  }
}

test("logs correlated start and terminal outcome for every lifecycle step", async () => {
  const { records: allRecords, stop } = createShutdownLoggingFixture({
    runtimeSessionId: "shutdown-log-test-session",
  })
  const result = await stop()
  const records = allRecords.filter(({ diagnosticEvent }) => diagnosticEvent === undefined)
  const debugRecords = allRecords.filter(({ diagnosticEvent }) => diagnosticEvent === "SHUTDOWN_STEP_TRANSITION")

  assert.ok(debugRecords.length > 0, "Every lifecycle step must emit a DEBUG diagnostic.")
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
    assert.deepEqual(
      stepRecords.map((record) => record.level),
      ["system", "system"],
      `Lifecycle step ${shutdownStep} must log its start and completion at INFO.`,
    )
    assert.ok(
      stepRecords.every((record) =>
        record.operation === "harvester-shutdown-step"
        && record.shutdownCorrelationId === "shutdown-log-test-session"
        && Number.isFinite(record.elapsedMs)),
      `Lifecycle step ${shutdownStep} must include stable operation, correlation and elapsed-time fields.`,
    )
    assert.equal(
      Number.isFinite(stepRecords[0].startedAt),
      true,
      `Lifecycle step ${shutdownStep} STARTED record must include its start timestamp.`,
    )
    assert.equal(
      stepRecords[1].startedAt,
      stepRecords[0].startedAt,
      `Lifecycle step ${shutdownStep} terminal record must retain its start timestamp.`,
    )
    assert.equal(
      Number.isFinite(stepRecords[1].endedAt),
      true,
      `Lifecycle step ${shutdownStep} terminal record must include its end timestamp.`,
    )
  }
})

test("logs the owning lifecycle step as failed and preserves the original error", async () => {
  const failure = new Error("synthetic market-intake failure")
  const { records: allRecords, state, stop } = createShutdownLoggingFixture({
    runtimeSessionId: "shutdown-log-failure-session",
    stopMarketIntake: async () => [failure],
  })

  await assert.rejects(stop(), (error) => error instanceof AggregateError)

  const records = allRecords.filter(({ diagnosticEvent }) => diagnosticEvent === undefined)
  const failedStep = records.find((record) =>
    record.shutdownStep === "STOP_MARKET_INTAKE" && record.stepStatus === "FAILED")
  assert.ok(failedStep, "A failed market-intake shutdown step must emit one FAILED lifecycle record.")
  assert.equal(failedStep.level, "error", "A failed lifecycle step must be visible at ERROR severity.")
  assert.ok(failedStep.error instanceof AggregateError, "The failed lifecycle transition must retain its aggregate failure.")
  assert.ok(failedStep.error.errors.includes(failure), "The aggregate log record must retain the original failure object.")
  assert.equal(failedStep.failureCode, "SHUTDOWN_STEP_FAILED", "An uncoded lifecycle failure must use the stable shutdown-step fallback code.")
  assert.equal(failedStep.shutdownCorrelationId, "shutdown-log-failure-session", "The failure record must retain shutdown correlation.")
  assert.equal(state.status, "SHUTDOWN_INCOMPLETE", "A logged failure must remain fail-closed.")
})
