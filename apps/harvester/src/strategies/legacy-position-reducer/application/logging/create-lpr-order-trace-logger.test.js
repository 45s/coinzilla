import assert from "node:assert/strict"
import test from "node:test"
import { createLprOrderTraceLogger } from "./create-lpr-order-trace-logger.js"

function createTraceLoggerFixture({ enabled = false } = {}) {
  const debugRecords = []
  const warnings = []
  const errors = []
  const logger = {
    debug: (record) => debugRecords.push(record),
    warn: (record) => warnings.push(record),
    error: (record) => errors.push(record),
  }
  return {
    debugRecords,
    warnings,
    errors,
    traceLogger: createLprOrderTraceLogger({
      logger,
      enabled,
    }),
  }
}

function emitEnabledTraceSamples({ traceLogger }) {
  traceLogger.debug({
    message: "LPR_ORDER_TRACE buy_decision.output",
    symbol: "LINEAUSDT",
    marketEventId: "event-42",
    buyDecision: {
      outcome: "WAIT",
      reasonCode: "ACCOUNT_QUOTE_COMMITMENT_EXCEEDED",
      explanation: "apiKey=must-not-appear",
    },
    accountSnapshot: { apiKey: "must-not-appear" },
  })
  traceLogger.warn({
    message: "LPR_ORDER_TRACE submission.result",
    symbol: "LINEAUSDT",
    submitted: false,
    reasonCode: "ACCOUNT_SAFETY_BLOCKER_ACTIVE",
  })
  traceLogger.warn({
    message: "HARVESTER_OPERATIONAL_WARNING",
    code: "STOP_PENDING",
  })
  traceLogger.error({
    message: "LPR_ORDER_TRACE evaluation.failed",
    symbol: "LINEAUSDT",
    error: {
      name: "TypeError",
      message: "must-not-appear",
      code: "LPR_SNAPSHOT_INVALID",
    },
  })
}

function assertEnabledTraceSamples({ debugRecords, warnings, errors }) {
  assert.equal(debugRecords.length, 0,
    "Enabled LPR traces must not remain hidden at DEBUG.")
  assert.deepEqual(warnings.slice(0, 2), [
    {
      message: "LPR_ORDER_TRACE buy_decision.output",
      strategyId: "legacy-position-reducer",
      symbol: "LINEAUSDT",
      marketEventId: "event-42",
      buyDecision: {
        outcome: "WAIT",
        reasonCode: "ACCOUNT_QUOTE_COMMITMENT_EXCEEDED",
      },
    },
    {
      message: "LPR_ORDER_TRACE submission.result",
      strategyId: "legacy-position-reducer",
      symbol: "LINEAUSDT",
      submitted: false,
      reasonCode: "ACCOUNT_SAFETY_BLOCKER_ACTIVE",
    },
  ], "WARN must contain bounded decision and submission evidence only.")
  assert.deepEqual(warnings[2], {
    message: "HARVESTER_OPERATIONAL_WARNING",
    code: "STOP_PENDING",
  }, "Unrelated warnings must not be rewritten.")
  assert.deepEqual(errors, [{
    message: "LPR_ORDER_TRACE evaluation.failed",
    strategyId: "legacy-position-reducer",
    symbol: "LINEAUSDT",
    error: {
      name: "TypeError",
      code: "LPR_SNAPSHOT_INVALID",
    },
  }], "LPR failures retain ERROR severity and safe error identity.")
}

test("routes sanitized LPR traces to DEBUG by default and preserves unrelated warnings", () => {
  const fixture = createTraceLoggerFixture()
  fixture.traceLogger.warn({
    message: "LPR_ORDER_TRACE order_event.received",
    symbol: "ADAUSDT",
    order: {
      side: "SELL",
      apiKey: "must-not-appear",
    },
  })
  fixture.traceLogger.debug({
    message: "LPR_ORDER_TRACE buy_decision.output",
    symbol: "ADAUSDT",
    buyDecision: {
      outcome: "WAIT",
      reasonCode: "ACCOUNT_QUOTE_COMMITMENT_EXCEEDED",
    },
  })
  fixture.traceLogger.warn({
    message: "HARVESTER_OPERATIONAL_WARNING",
    code: "STOP_PENDING",
  })

  assert.deepEqual(fixture.debugRecords, [
    {
      message: "LPR_ORDER_TRACE order_event.received",
      strategyId: "legacy-position-reducer",
      symbol: "ADAUSDT",
      order: { side: "SELL" },
    },
    {
      message: "LPR_ORDER_TRACE buy_decision.output",
      strategyId: "legacy-position-reducer",
      symbol: "ADAUSDT",
      buyDecision: {
        outcome: "WAIT",
        reasonCode: "ACCOUNT_QUOTE_COMMITMENT_EXCEEDED",
      },
    },
  ], "Disabled diagnostics must remain bounded DEBUG records.")
  assert.deepEqual(fixture.warnings, [{
    message: "HARVESTER_OPERATIONAL_WARNING",
    code: "STOP_PENDING",
  }], "Unrelated operational warnings must retain their original severity.")
})

test("promotes only bounded LPR trace records to WARN when explicitly enabled", () => {
  const fixture = createTraceLoggerFixture({ enabled: true })
  emitEnabledTraceSamples(fixture)
  assertEnabledTraceSamples(fixture)
})

test("isolates trace logger transport failures", () => {
  const traceLogger = createLprOrderTraceLogger({
    logger: {
      debug() {
        throw new Error("logger unavailable")
      },
      warn() {
        throw new Error("logger unavailable")
      },
    },
    enabled: true,
  })
  assert.doesNotThrow(() => traceLogger.warn({
    message: "LPR_ORDER_TRACE order_event.received",
  }), "Logger transport failures must not escape the diagnostic boundary.")
  assert.doesNotThrow(() => traceLogger.debug({
    message: "LPR_ORDER_TRACE buy_decision.output",
  }), "DEBUG-to-WARN promotion must remain observational.")
})
