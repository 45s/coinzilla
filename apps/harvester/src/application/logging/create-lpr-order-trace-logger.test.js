import assert from "node:assert/strict"
import test from "node:test"
import { createLprOrderTraceLogger } from "./create-lpr-order-trace-logger.js"

test("emits sanitized LPR traces at DEBUG regardless of opt-in flags and preserves operational warnings", () => {
  const debugRecords = []
  const warnings = []
  const logger = {
    debug: (record) => debugRecords.push(record),
    warn: (record) => warnings.push(record),
  }
  const traceLogger = createLprOrderTraceLogger({
    logger,
    enabled: false,
  })

  traceLogger.warn({
    message: "LPR_ORDER_TRACE order_event.received",
    symbol: "ADAUSDT",
    order: {
      side: "SELL",
      apiKey: "must-not-appear",
    },
  })
  traceLogger.warn({
    message: "HARVESTER_OPERATIONAL_WARNING",
    code: "STOP_PENDING",
  })

  assert.deepEqual(debugRecords, [{
    message: "LPR_ORDER_TRACE order_event.received",
    strategyId: "legacy-position-reducer",
    symbol: "ADAUSDT",
    order: { side: "SELL" },
  }], "LPR traces must be available at DEBUG without a runtime opt-in.")
  assert.deepEqual(warnings, [{
    message: "HARVESTER_OPERATIONAL_WARNING",
    code: "STOP_PENDING",
  }], "Unrelated operational warnings must retain their original severity.")
})

test("isolates trace logger transport failures", () => {
  const traceLogger = createLprOrderTraceLogger({
    logger: {
      debug() {
        throw new Error("logger unavailable")
      },
    },
  })
  assert.doesNotThrow(() => traceLogger.warn({
    message: "LPR_ORDER_TRACE order_event.received",
  }), "Logger transport failures must not escape the diagnostic boundary.")
})
