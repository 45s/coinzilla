import assert from "node:assert/strict"
import test from "node:test"
import { createLprOrderTraceLogger } from "./create-lpr-order-trace-logger.js"

test("suppresses opt-in trace records when disabled but preserves operational warnings", () => {
  const warnings = []
  const logger = {
    warn: (record) => warnings.push(record),
  }
  const traceLogger = createLprOrderTraceLogger({\n    logger,\n    enabled: false,\n  })

  traceLogger.warn({
    message: "LPR_ORDER_TRACE order_event.received",
    order: {
      apiKey: "must-not-appear",
    },
  })
  traceLogger.warn({
    message: "HARVESTER_OPERATIONAL_WARNING",
    code: "STOP_PENDING",
  })

  assert.deepEqual(warnings, [
    {
      message: "HARVESTER_OPERATIONAL_WARNING",
      code: "STOP_PENDING",
    },
  ], "Disabling LPR traces must not suppress unrelated operational warnings.")
})

test("sanitizes and isolates enabled trace records", () => {
  const warnings = []
  const traceLogger = createLprOrderTraceLogger({
    logger: {
      warn: (record) => warnings.push(record),
    },
    enabled: true,
  })

  traceLogger.warn({
    message: "LPR_ORDER_TRACE order_event.received",
    symbol: "ADAUSDT",
    order: {
      side: "SELL",
      price: "0.4567",
      apiKey: "must-not-appear",
    },
  })

  assert.deepEqual(warnings, [{
    message: "LPR_ORDER_TRACE order_event.received",
    symbol: "ADAUSDT",
    order: {
      side: "SELL",
      price: "0.4567",
    },
  }], "Enabled traces must preserve useful facts and exclude arbitrary payload fields.")

  const failingLogger = createLprOrderTraceLogger({
    logger: {
      warn() {
        throw new Error("logger unavailable")
      },
    },
    enabled: true,
  })
  assert.doesNotThrow(() => failingLogger.warn({
    message: "LPR_ORDER_TRACE order_event.received",
  }), "Logger transport failures must not escape the diagnostic boundary.")
})
