import assert from "node:assert/strict"
import test from "node:test"
import { createGridOrderTraceLogger } from "./create-order-trace-logger.js"

function createNestedCause() {
  return Object.assign(new Error("Exchange rejected the order."), {
    code: "PERCENT_PRICE_BY_SIDE",
    cause: Object.assign(
      new Error("Price filter rejected the submitted limit."),
      { code: "PRICE_FILTER" },
    ),
  })
}

test("emits sanitized Grid traces through DEBUG with a deterministic timestamp", () => {
  const records = []
  const warnings = []
  const cause = createNestedCause()
  const logger = createGridOrderTraceLogger({
    logger: {
      debug: (record) => records.push(record),
      warn: (record) => warnings.push(record),
    },
    enabled: true,
    now: () => 1_800_000_000_000,
  })

  logger.debug({
    message: "GRID_ORDER_TRACE order.submission.failure",
    symbol: "HYPEUSDT",
    side: "BUY",
    price: "68.5",
    quantity: "0.123",
    accumulatedQuantity: "0.123",
    accumulatedQuoteQuantity: "8.427",
    fillReconciliationPendingCount: 2,
    activeOnly: false,
    REASON: "Broker rejected the order because the price filter failed.",
    error: cause,
    apiKey: "must-not-be-logged",
    request: {
      signature: "must-not-be-logged",
    },
    providerUrl: "https://must-not-be-logged.invalid",
  })

  assert.equal(records.length, 1)
  assert.equal(records[0].observedAt, "2027-01-15T08:00:00.000Z")
  assert.equal(records[0].symbol, "HYPEUSDT")
  assert.equal(records[0].price, "68.5")
  assert.equal(records[0].accumulatedQuantity, "0.123")
  assert.equal(records[0].accumulatedQuoteQuantity, "8.427")
  assert.equal(records[0].fillReconciliationPendingCount, 2)
  assert.equal(records[0].activeOnly, false)
  assert.equal(
    records[0].REASON,
    "Broker rejected the order because the price filter failed.",
  )
  assert.equal(typeof records[0].errorStack, "string")
  assert.deepEqual(records[0].causeChain, [
    {
      name: "Error",
      code: "PERCENT_PRICE_BY_SIDE",
      message: "Exchange rejected the order.",
    },
    {
      name: "Error",
      code: "PRICE_FILTER",
      message: "Price filter rejected the submitted limit.",
    },
  ])
  assert.equal(Object.hasOwn(records[0], "apiKey"), false)
  assert.equal(Object.hasOwn(records[0], "request"), false)
  assert.equal(Object.hasOwn(records[0], "providerUrl"), false)
  assert.equal(warnings.length, 0)
})

test("suppresses Grid trace records unless the exact bootstrap flag enables them", () => {
  const records = []
  const logger = createGridOrderTraceLogger({
    logger: { debug: (record) => records.push(record) },
    enabled: false,
  })

  logger.debug({
    message: "GRID_ORDER_TRACE order.submission.input",
    symbol: "HYPEUSDT",
  })
  logger.debug({
    message: "ordinary application debug record",
    symbol: "HYPEUSDT",
  })

  assert.deepEqual(records, [
    {
      message: "ordinary application debug record",
      symbol: "HYPEUSDT",
    },
  ])
})

test("never promotes Grid trace records to WARN when enabled", () => {
  const records = []
  const warnings = []
  const logger = createGridOrderTraceLogger({
    logger: {
      debug: (record) => records.push(record),
      warn: (record) => warnings.push(record),
    },
    enabled: true,
  })

  logger.debug({
    message: "GRID_ORDER_TRACE diagnostics.configuration",
    outcome: "ENABLED",
  })

  assert.equal(records.length, 1)
  assert.equal(warnings.length, 0)
})

test("does not allow caller-controlled trace messages or timestamps to bypass sanitization", () => {
  const records = []
  const logger = createGridOrderTraceLogger({
    logger: { debug: (record) => records.push(record) },
    enabled: true,
    now: () => 1_800_000_000_000,
  })

  logger.debug({
    message: "GRID_ORDER_TRACE apiKey=must-not-be-logged",
    observedAt: "caller-controlled timestamp",
    outcome: "BLOCKED",
  })

  assert.equal(records.length, 1)
  assert.equal(records[0].message, "GRID_ORDER_TRACE")
  assert.equal(records[0].observedAt, "2027-01-15T08:00:00.000Z")
  assert.equal(JSON.stringify(records[0]).includes("must-not-be-logged"), false)
  assert.equal(JSON.stringify(records[0]).includes("caller-controlled"), false)
})
