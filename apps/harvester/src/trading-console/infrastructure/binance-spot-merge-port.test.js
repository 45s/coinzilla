import assert from "node:assert/strict"
import test from "node:test"

import { createBinanceSpotMergePort } from "./binance-spot-merge-port.js"
import {
  isZeroDecimal,
  logPortStage,
  mapMarketRules,
} from "./binance-spot-merge-port-protocol.js"

const identity = Object.freeze({
  providerType: "binance",
  providerInstanceId: "binance-testnet",
  accountId: "primary",
  environment: "testnet",
})

function manualOrder({ brokerOrderId, overrides = {} }) {
  return {
    brokerOrderId,
    clientOrderId: ["manual-", brokerOrderId].join(""),
    symbol: "BTCUSDT",
    side: "BUY",
    type: "LIMIT",
    status: "OPEN",
    originalQuantity: "0.01000000",
    executedQuantity: "0.00000000",
    remainingQuantity: "0.01000000",
    limitPrice: "65000.00",
    timeInForce: "GTC",
    ...overrides,
  }
}

function createFakeBrokerReads({ orders, runtimeReady }) {
  return {
    isMutationReady: () => runtimeReady,
    getExchangeMarkets: async () => ({
      ok: true,
      data: [{ symbol: "BTCUSDT" }],
    }),
    getManualOpenOrders: async ({ symbol }) => ({
      ok: true,
      data: [...orders.values()].filter(order => order.symbol === symbol),
    }),
    getManualOrder: async ({ symbol, orderId }) => ({
      ok: true,
      data: orders.get(String(orderId))?.symbol === symbol
        ? orders.get(String(orderId))
        : null,
    }),
    getOpenOrders: async () => ({
      ok: true,
      data: [...orders.values()].map(order => ({
        id: order.brokerOrderId,
        symbol: order.symbol,
      })),
    }),
    getManualMarketRules: async ({ symbol }) => ({
      ok: true,
      data: {
        symbol,
        tickSize: "0.01",
        stepSize: "0.00001",
        minQuantity: "0.00001",
        minNotional: "5",
        supportedOrderTypes: ["LIMIT", "LIMIT_MAKER"],
        unvalidatedConstraints: [],
      },
    }),
    getOrderPriceBounds: async ({ symbol, side }) => ({
      ok: true,
      data: {
        status: "NOT_APPLICABLE",
        symbol,
        side,
      },
    }),
  }
}

function createFakeBrokerMutations({ orders, calls }) {
  return {
    cancelOrder: async input => {
      calls.push(["cancelOrder", input])
      const order = orders.get(String(input.orderId))
      if (order) {
        orders.set(String(input.orderId), {
          ...order,
          status: "CANCELED",
        })
      }
      return {
        ok: true,
        mutationOutcome: "CONFIRMED",
      }
    },
    placeOrder: async ({ order }) => {
      calls.push(["placeOrder", order])
      const replacement = manualOrder({
        brokerOrderId: "201",
        overrides: {
          clientOrderId: order.clientOrderId,
          originalQuantity: order.quantity,
          remainingQuantity: order.quantity,
          limitPrice: order.price,
          side: order.side,
          timeInForce: order.timeInForce,
          ...(order.selfTradePreventionMode === undefined
            ? {}
            : { executionPolicy: { selfTradePreventionMode: order.selfTradePreventionMode } }),
        },
      })
      orders.set("201", replacement)
      return {
        ok: true,
        mutationOutcome: "CONFIRMED",
        data: {
          brokerOrderId: "201",
        },
      }
    },
  }
}

function createFixture({ allowOrderMutations = true, runtimeReady = true } = {}) {
  const calls = []
  const logs = []
  const orders = new Map([
    ["101", manualOrder({ brokerOrderId: "101" })],
    ["102", manualOrder({
      brokerOrderId: "102",
      overrides: { limitPrice: "66000.00" },
    })],
    ["103", manualOrder({
      brokerOrderId: "103",
      overrides: { limitPrice: "65500.00" },
    })],
  ])
  const broker = {
    ...createFakeBrokerReads({
      orders,
      runtimeReady,
    }),
    ...createFakeBrokerMutations({
      orders,
      calls,
    }),
  }
  const port = createBinanceSpotMergePort({
    broker,
    identity,
    allowOrderMutations,
    logger: {
      debug: value => logs.push(value),
      warn: value => logs.push(value),
    },
  })
  return {
    port,
    broker,
    calls,
    logs,
    orders,
  }
}

test("reads exact account-scoped Binance manual orders and authoritative market rules", async () => {
  const { port } = createFixture()
  const orders = await port.listMergeableOrders({ symbol: "BTCUSDT" })
  const read = await port.readOrders({ sourceOrderIds: ["101", "102"] })
  const rules = await port.readMarketRules({
    symbol: "BTCUSDT",
    side: "BUY",
  })

  assert.equal(orders.ok, true)
  assert.equal(orders.data[0].providerInstanceId, identity.providerInstanceId)
  assert.equal(read.ok, true)
  assert.deepEqual(read.data.map(order => order.brokerOrderId), ["101", "102"])
  assert.equal(rules.ok, true)
  assert.equal(rules.data.tickSize, "0.01")
  assert.equal(rules.data.stepSize, "0.00001")
})

test("returns a structured domain error for an invalid symbol-scoped selection", () => {
  const { port } = createFixture()
  const result = port.setSelectedSymbol({
    symbol: "",
    sourceOrderIds: ["101"],
  })

  assert.equal(result.ok, false)
  assert.equal(result.errors[0].name, "TradingConsoleMergeError")
  assert.equal(result.errors[0].code, "TRADING_CONSOLE_MERGE_SELECTION_INVALID")
})

test("uses the selected symbol to disambiguate per-symbol Binance order IDs", async () => {
  const { port, broker } = createFixture()
  const readSymbols = []
  broker.getOpenOrders = async () => {
    throw new Error("Selected symbol should avoid ambiguous account-wide ID lookup")
  }
  broker.getManualOrder = async ({ symbol, orderId }) => {
    readSymbols.push(symbol)
    return {
      ok: true,
      data: manualOrder({
        brokerOrderId: String(orderId),
        overrides: { symbol },
      }),
    }
  }

  const selection = port.setSelectedSymbol({
    symbol: "ETHUSDT",
    sourceOrderIds: ["101", "102"],
  })
  const result = await port.readOrders({
    sourceOrderIds: ["101", "102"],
  })

  assert.equal(selection.ok, true)
  assert.equal(result.ok, true)
  assert.deepEqual(readSymbols, ["ETHUSDT", "ETHUSDT"])
  assert.deepEqual(result.data.map(order => order.symbol), ["ETHUSDT", "ETHUSDT"])
})

test("resolves unseeded Binance order symbols from an awaited account-wide open-order snapshot", async () => {
  const { port, broker } = createFixture()
  let accountReadCount = 0
  const readAccountOrders = broker.getOpenOrders
  broker.getOpenOrders = async input => {
    accountReadCount += 1
    return readAccountOrders(input)
  }

  const result = await port.readOrders({
    sourceOrderIds: ["101", "102"],
  })

  assert.equal(result.ok, true, "Unseeded source IDs must resolve from the authoritative account-wide snapshot.")
  assert.equal(accountReadCount, 1, "The account-wide open-order read must be awaited exactly once.")
  assert.deepEqual(
    result.data.map(order => order.symbol),
    ["BTCUSDT", "BTCUSDT"],
    "Every source detail read must use the symbol returned by the account-wide snapshot.",
  )
})

test("uses current side-specific Binance price bounds and ignores disabled zero-valued filters", async () => {
  const { port, broker } = createFixture()
  broker.getManualMarketRules = async () => ({
    ok: true,
    data: {
      symbol: "BTCUSDT",
      tickSize: "0.01000000",
      stepSize: "0.00001000",
      minPrice: "0.00000000",
      maxPrice: "0.00000000",
      minQuantity: "0.00000000",
      maxQuantity: "0.00000000",
      minNotional: "0.00000000",
      supportedOrderTypes: ["LIMIT"],
      unvalidatedConstraints: [
        {
          type: "DYNAMIC_PRICE_BAND",
          scope: "SYMBOL",
        },
      ],
    },
  })
  broker.getOrderPriceBounds = async ({ side }) => ({
    ok: true,
    data: {
      status: "SUPPORTED",
      symbol: "BTCUSDT",
      side,
      minPrice: "64000.00",
      maxPrice: "66000.00",
    },
  })

  const rules = await port.readMarketRules({
    symbol: "BTCUSDT",
    side: "BUY",
  })
  assert.equal(rules.ok, true)
  assert.equal(rules.data.minPrice, "64000.00")
  assert.equal(rules.data.maxPrice, "66000.00")
  assert.equal(rules.data.minQuantity, undefined)
  assert.equal(rules.data.minNotional, undefined)
})

test("fails closed when current price bounds belong to another symbol or side", async () => {
  const { port, broker } = createFixture()
  broker.getOrderPriceBounds = async ({ side }) => ({
    ok: true,
    data: {
      status: "SUPPORTED",
      symbol: "ETHUSDT",
      side,
      minPrice: "1000",
      maxPrice: "4000",
    },
  })

  const result = await port.readMarketRules({
    symbol: "BTCUSDT",
    side: "BUY",
  })

  assert.equal(result.ok, false)
  assert.equal(result.errors[0].code, "TRADING_CONSOLE_MERGE_MARKET_RULES_INCOMPLETE")
})

test("fails closed when Binance reports an unmodeled exchange constraint", async () => {
  const { port, broker } = createFixture()
  broker.getManualMarketRules = async () => ({
    ok: true,
    data: {
      symbol: "BTCUSDT",
      tickSize: "0.01",
      stepSize: "0.00001",
      supportedOrderTypes: ["LIMIT"],
      unvalidatedConstraints: [
        {
          type: "UNMODELED_EXCHANGE_CONSTRAINT",
          sourceFilterType: "UNKNOWN_FILTER",
        },
      ],
    },
  })

  const rules = await port.readMarketRules({
    symbol: "BTCUSDT",
    side: "BUY",
  })
  assert.equal(rules.ok, false)
  assert.equal(rules.errors[0].code, "TRADING_CONSOLE_MERGE_MARKET_RULES_INCOMPLETE")
})

test("blocks mutation until explicit authorization and runtime readiness are both true", () => {
  const unauthorized = createFixture({
    allowOrderMutations: false,
  })
  const runtimeNotReady = createFixture({
    allowOrderMutations: true,
    runtimeReady: false,
  })
  assert.equal(unauthorized.port.isMutationReady(), false)
  assert.equal(runtimeNotReady.port.isMutationReady(), false)
})

test("preserves cancellation outcome and submits one exact GTC replacement with readback", async () => {
  const { port, calls, orders } = createFixture()
  const canceled = await port.cancelOrder({
    brokerOrderId: "101",
    symbol: "BTCUSDT",
  })
  const submitted = await port.submitOrder({
    symbol: "BTCUSDT",
    side: "BUY",
    quantity: "0.02000000",
    price: "65500.00",
    timeInForce: "GTC",
    executionPolicy: {
      selfTradePreventionMode: "NONE",
    },
    sourceOrderIds: ["101", "102"],
  })

  assert.equal(canceled.mutationOutcome, "CONFIRMED")
  assert.equal(submitted.ok, true)
  assert.equal(submitted.orderOutcome, "CONFIRMED")
  assert.equal(submitted.data.brokerOrderId, "201")
  assert.equal(submitted.data.providerInstanceId, identity.providerInstanceId)
  assert.equal(orders.get("201").timeInForce, "GTC")
  assert.equal(calls[1][0], "placeOrder")
  assert.equal(calls[1][1].type, "LIMIT")
  assert.equal(calls[1][1].selfTradePreventionMode, "NONE")
  assert.match(calls[1][1].clientOrderId, /^czm-[a-f0-9]{28}$/)
})

test("records an unknown source-cancellation outcome without claiming success", async () => {
  const { port, broker, logs } = createFixture()
  const providerError = new Error("cancel acknowledgement lost")
  broker.cancelOrder = async () => ({
    ok: false,
    mutationOutcome: "UNKNOWN",
    errors: [providerError],
  })

  const result = await port.cancelOrder({
    brokerOrderId: "101",
    symbol: "BTCUSDT",
  })

  assert.equal(result.mutationOutcome, "UNKNOWN")
  assert.ok(logs.some(record => record.stage === "source-cancellation.dispatch" && record.status === "unknown"))
})

test("preserves unknown replacement submission outcomes without retrying", async () => {
  const { port, broker, logs } = createFixture()
  const providerError = new Error("provider timeout")
  let readbackCount = 0
  broker.placeOrder = async () => ({
    ok: false,
    mutationOutcome: "OUTCOME_UNKNOWN",
    errors: [providerError],
  })
  broker.getManualOrder = async () => {
    readbackCount += 1
    return {
      ok: true,
      data: null,
    }
  }

  const result = await port.submitOrder({
    symbol: "BTCUSDT",
    side: "BUY",
    quantity: "0.02000000",
    price: "65500.00",
    timeInForce: "GTC",
  })

  assert.equal(result.mutationOutcome, "UNKNOWN")
  assert.equal(result.error.name, "TradingConsoleMergeError")
  assert.equal(result.error.cause, providerError)
  assert.equal(readbackCount, 0)
  assert.ok(logs.some(record => record.stage === "replacement.dispatch" && record.status === "unknown"))
})

test("treats missing replacement readback as an unknown outcome and preserves the cause", async () => {
  const { port, broker, logs } = createFixture()
  const providerError = new Error("order readback unavailable")
  broker.getManualOrder = async () => ({
    ok: false,
    errors: [providerError],
  })

  const result = await port.submitOrder({
    symbol: "BTCUSDT",
    side: "BUY",
    quantity: "0.02000000",
    price: "65500.00",
    timeInForce: "GTC",
  })

  assert.equal(result.mutationOutcome, "UNKNOWN")
  assert.equal(result.error.name, "TradingConsoleMergeError")
  assert.equal(result.error.cause, providerError)
  assert.ok(logs.some(record => record.stage === "replacement.readback" && record.status === "unknown"))
})

test("emits redacted stage diagnostics without logging provider payloads", async () => {
  const { port, logs } = createFixture()
  await port.readOrders({ sourceOrderIds: ["101"] })
  await port.readMarketRules({
    symbol: "BTCUSDT",
    side: "BUY",
  })
  await port.listMergeableOrders({ symbol: "BTCUSDT" })
  await port.cancelOrder({
    brokerOrderId: "101",
    symbol: "BTCUSDT",
  })

  assert.ok(logs.some(record => record.stage === "account-open-orders.read" && record.status === "started"))
  assert.ok(logs.some(record => record.stage === "source-order.detail-read" && record.status === "completed"))
  assert.ok(logs.some(record => record.stage === "source-orders.read" && record.status === "completed"))
  assert.ok(logs.some(record => record.stage === "market-rules.snapshot" && record.status === "completed"))
  assert.ok(logs.some(record => record.stage === "manual-open-orders.read" && record.status === "started"))
  assert.ok(logs.some(record => record.stage === "manual-open-orders.read" && record.status === "completed"))
  assert.ok(logs.some(record => record.stage === "source-cancellation.dispatch" && record.status === "completed"))
  assert.equal(JSON.stringify(logs).includes("test-secret"), false)
})


test("fails closed for malformed manual-order lists and duplicate broker identities", async () => {
  const malformed = createFixture()
  malformed.broker.getManualOpenOrders = async () => ({
    ok: true,
    data: { orders: [] },
  })
  const malformedResult = await malformed.port.listMergeableOrders({ symbol: "BTCUSDT" })
  assert.equal(malformedResult.ok, false)
  assert.equal(malformedResult.errors[0].code, "BINANCE_SPOT_MERGE_PROVIDER_READ_FAILED")

  const duplicate = createFixture()
  const repeated = manualOrder({ brokerOrderId: "101" })
  duplicate.broker.getManualOpenOrders = async () => ({
    ok: true,
    data: [repeated, repeated],
  })
  const duplicateResult = await duplicate.port.listMergeableOrders({ symbol: "BTCUSDT" })
  assert.equal(duplicateResult.ok, false)
  assert.equal(duplicateResult.errors[0].code, "TRADING_CONSOLE_MERGE_PREFLIGHT_INVALID")
})

test("rejects missing symbols and invalid authoritative order-read inputs", async () => {
  const { port } = createFixture()
  const missingSymbol = await port.listMergeableOrders({ symbol: "  " })
  const missingIds = await port.readOrders({ sourceOrderIds: [] })
  assert.equal(missingSymbol.errors[0].code, "TRADING_CONSOLE_MERGE_SELECTION_INVALID")
  assert.equal(missingIds.errors[0].code, "TRADING_CONSOLE_MERGE_SELECTION_INVALID")
})

test("fails closed when account-wide open orders are malformed or no longer contain selected IDs", async () => {
  const malformed = createFixture()
  malformed.broker.getOpenOrders = async () => ({
    ok: true,
    data: null,
  })
  const malformedResult = await malformed.port.readOrders({ sourceOrderIds: ["unknown-1"] })
  assert.equal(malformedResult.ok, false)
  assert.equal(malformedResult.errors[0].code, "TRADING_CONSOLE_MERGE_PREFLIGHT_FAILED")

  const missing = createFixture()
  missing.broker.getOpenOrders = async () => ({
    ok: true,
    data: [],
  })
  const missingResult = await missing.port.readOrders({ sourceOrderIds: ["unknown-2"] })
  assert.equal(missingResult.ok, false)
  assert.equal(missingResult.errors[0].code, "TRADING_CONSOLE_MERGE_SOURCE_ORDERS_CHANGED")
})

test("distinguishes missing manual-order readback from provider read failure", async () => {
  const missing = createFixture()
  missing.port.setSelectedSymbol({
    symbol: "BTCUSDT",
    sourceOrderIds: ["101", "102"],
  })
  missing.broker.getManualOrder = async () => ({
    ok: true,
    data: null,
  })
  const missingResult = await missing.port.readOrders({ sourceOrderIds: ["101"] })
  assert.equal(missingResult.ok, false)
  assert.equal(missingResult.errors[0].code, "TRADING_CONSOLE_MERGE_SOURCE_ORDERS_CHANGED")

  const failed = createFixture()
  failed.port.setSelectedSymbol({
    symbol: "BTCUSDT",
    sourceOrderIds: ["101", "102"],
  })
  failed.broker.getManualOrder = async () => ({
    ok: false,
    errors: [{
      code: "BINANCE_ORDER_READ_FAILED",
      message: "provider read failed",
    }],
  })
  const failedResult = await failed.port.readOrders({ sourceOrderIds: ["101"] })
  assert.equal(failedResult.ok, false)
  assert.equal(failedResult.errors[0].code, "BINANCE_ORDER_READ_FAILED")
})

test("fails closed for unavailable or unsupported Binance market rules", () => {
  const validBounds = {
    ok: true,
    data: {
      status: "NOT_APPLICABLE",
      symbol: "BTCUSDT",
      side: "BUY",
    },
  }
  const unavailable = mapMarketRules({
    result: { ok: false },
    boundsResult: validBounds,
    symbol: "BTCUSDT",
    side: "BUY",
  })
  const unsupported = mapMarketRules({
    result: {
      ok: true,
      data: {
        symbol: "BTCUSDT",
        tickSize: "0.01",
        stepSize: "0.01",
      },
    },
    boundsResult: validBounds,
    symbol: "BTCUSDT",
    side: "BUY",
  })
  assert.equal(unavailable.errors[0].code, "TRADING_CONSOLE_MERGE_MARKET_RULES_UNAVAILABLE")
  assert.equal(unsupported.errors[0].code, "TRADING_CONSOLE_MERGE_MARKET_RULES_INCOMPLETE")
})

test("fails closed for unknown and incomplete Binance dynamic price bounds", () => {
  const validRules = {
    ok: true,
    data: {
      symbol: "BTCUSDT",
      tickSize: "0.01",
      stepSize: "0.00001",
      supportedOrderTypes: ["LIMIT"],
      unvalidatedConstraints: [],
    },
  }
  const unknownBounds = mapMarketRules({
    result: validRules,
    boundsResult: {
      ok: true,
      data: {
        status: "UNKNOWN",
        symbol: "BTCUSDT",
        side: "BUY",
      },
    },
    symbol: "BTCUSDT",
    side: "BUY",
  })
  const incompleteBounds = mapMarketRules({
    result: validRules,
    boundsResult: {
      ok: true,
      data: {
        status: "SUPPORTED",
        symbol: "BTCUSDT",
        side: "BUY",
        minPrice: "1",
      },
    },
    symbol: "BTCUSDT",
    side: "BUY",
  })
  assert.equal(unknownBounds.errors[0].code, "TRADING_CONSOLE_MERGE_MARKET_RULES_UNAVAILABLE")
  assert.equal(incompleteBounds.errors[0].code, "TRADING_CONSOLE_MERGE_MARKET_RULES_INCOMPLETE")
})
test("handles disabled decimal filters and contains diagnostic logger failures", () => {
  assert.equal(isZeroDecimal(undefined), true)
  assert.equal(isZeroDecimal("0.0000"), true)
  assert.equal(isZeroDecimal("not-a-decimal"), false)

  const records = []
  logPortStage({
    logger: {
      debug: record => records.push(record),
      warn: record => records.push(record),
    },
    identity,
    stage: "merge.test",
    status: "blocked",
    details: { reasonCode: "TEST_BLOCKED" },
  })
  assert.equal(records[0].reasonCode, "TEST_BLOCKED")
  assert.equal(records[0].status, "blocked")
  assert.doesNotThrow(() => logPortStage({
    logger: { debug: () => { throw new Error("logger unavailable") } },
    identity,
    stage: "merge.test",
    status: "completed",
  }))
})


test("preserves provider failures from manual-list and account-wide open-order reads", async () => {
  const manualFailure = createFixture()
  manualFailure.broker.getManualOpenOrders = async () => ({
    ok: false,
    errors: [{
      code: "BINANCE_MANUAL_LIST_FAILED",
      message: "manual list unavailable",
    }],
  })
  const manualResult = await manualFailure.port.listMergeableOrders({ symbol: "BTCUSDT" })
  assert.equal(manualResult.ok, false)
  assert.equal(manualResult.errors[0].code, "BINANCE_MANUAL_LIST_FAILED")

  const accountFailure = createFixture()
  accountFailure.broker.getOpenOrders = async () => ({
    ok: false,
    errors: [{
      code: "BINANCE_ACCOUNT_ORDERS_FAILED",
      message: "account list unavailable",
    }],
  })
  const accountResult = await accountFailure.port.readOrders({ sourceOrderIds: ["unseeded-order"] })
  assert.equal(accountResult.ok, false)
  assert.equal(accountResult.errors[0].code, "BINANCE_ACCOUNT_ORDERS_FAILED")
})

test("ignores incomplete account-wide order rows and blocks unresolved source identities", async () => {
  const { port, broker } = createFixture()
  broker.getOpenOrders = async () => ({
    ok: true,
    data: [
      { id: "101" },
      { symbol: "BTCUSDT" },
      {
        id: "102",
        symbol: "BTCUSDT",
      },
    ],
  })
  const result = await port.readOrders({ sourceOrderIds: ["101", "102"] })
  assert.equal(result.ok, false)
  assert.equal(result.errors[0].code, "TRADING_CONSOLE_MERGE_SOURCE_ORDERS_CHANGED")
})
