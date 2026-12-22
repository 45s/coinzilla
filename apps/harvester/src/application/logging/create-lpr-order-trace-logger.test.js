import assert from "node:assert/strict"
import test from "node:test"
import { createLprOrderTraceLogger } from "./create-lpr-order-trace-logger.js"

test("routes LPR order traces to DEBUG by default and preserves sanitized identity", () => {
  const debug = []
  const warn = []
  const logger = createLprOrderTraceLogger({
    logger: {
      debug: (record) => debug.push(record),
      warn: (record) => warn.push(record),
    },
  })

  logger.debug({
    message: "LPR_ORDER_TRACE broker.submission.result",
    symbol: "ADAUSDT",
    apiKey: "must-not-appear",
  })

  assert.equal(debug.length, 1)
  assert.equal(debug[0].strategyId, "legacy-position-reducer")
  assert.equal(debug[0].symbol, "ADAUSDT")
  assert.equal(Object.hasOwn(debug[0], "apiKey"), false)
  assert.equal(warn.length, 0)
})

test("promotes LPR order traces to WARN only when explicitly enabled", () => {
  const debug = []
  const warn = []
  const logger = createLprOrderTraceLogger({
    logger: {
      debug: (record) => debug.push(record),
      warn: (record) => warn.push(record),
    },
    enabled: true,
  })

  logger.debug({
    message: "LPR_ORDER_TRACE decision.blocked",
    reasonCode: "RISK_LIMIT",
  })

  assert.equal(debug.length, 0)
  assert.equal(warn.length, 1)
  assert.equal(warn[0].reasonCode, "RISK_LIMIT")
})

test("forwards unrelated application logs unchanged", () => {
  const records = []
  const logger = createLprOrderTraceLogger({
    logger: {
      info: (...args) => records.push(args),
    },
  })
  const record = {
    message: "application.started",
    context: { source: "bootstrap" },
  }

  logger.info(record, "extra")

  assert.deepEqual(records, [[record, "extra"]])
})

test("returns undefined when no logger is configured", () => {
  assert.equal(createLprOrderTraceLogger(), undefined)
})

test("does not let diagnostic logger failures escape", () => {
  const logger = createLprOrderTraceLogger({
    logger: {
      warn() {
        throw new Error("transport unavailable")
      },
    },
    enabled: true,
  })

  assert.doesNotThrow(() => logger.warn({
    message: "LPR_ORDER_TRACE broker.submission.result",
  }))
})
