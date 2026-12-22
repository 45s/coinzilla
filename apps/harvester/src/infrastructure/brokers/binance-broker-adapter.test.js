import test from "node:test"
import assert from "node:assert/strict"
import { Market, TradingRules } from "@coinzilla/entities"
import { createBinanceBrokerAdapter } from "./binance-broker-adapter.js"

const createClient = () => {
  const calls = []
  const result = { ok: true,
data: {} }
  const client = {
    connect: async () => calls.push(["connect"]),
    disconnect: async () => calls.push(["disconnect"]),
    createOrder: async (input) => { calls.push(["createOrder", input]); return result },
    cancelOrder: async (input) => { calls.push(["cancelOrder", input]); return result },
    getOpenOrders: async (input) => { calls.push(["getOpenOrders", input]); return result },
    getFills: async (input) => { calls.push(["getFills", input]); return result },
    getCanonicalOrderHistory: async (input) => { calls.push(["getCanonicalOrderHistory", input]); return result },
    getCanonicalOrder: async (input) => { calls.push(["getCanonicalOrder", input]); return result },
    getAccountSnapshot: async () => { calls.push(["getAccountSnapshot"]); return result },
    getSymbolFilters: async (input) => { calls.push(["getSymbolFilters", input]); return result },
    getOrderPriceBounds: async (input) => { calls.push(["getOrderPriceBounds", input]); return result },
    getExchangeMarkets: async () => { calls.push(["getExchangeMarkets"]); return result },
    getPrices: async (input) => { calls.push(["getPrices", input]); return result },
    getCandles: async (input) => { calls.push(["getCandles", input]); return result },
    subscribeForPrices: async (input) => { calls.push(["subscribeForPrices", input]); return result },
    subscribeForCandles: async (input) => { calls.push(["subscribeForCandles", input]); return result },
    subscribeForBookTicker: async (input) => { calls.push(["subscribeForBookTicker", input]); return result },
    subscribeForUserData: async (input) => { calls.push(["subscribeForUserData", input]); return result },
  }
  return { calls,
client,
result }
}

const config = { apiKey: "test-key",
apiSecret: "test-secret",
tradingMode: "testnet" }

test("adapts Harvester placeOrder to Binance createOrder without changing the result", async () => {
  const { calls, client, result } = createClient()
  const broker = createBinanceBrokerAdapter({
    config,
    brokerFactory: () => client,
  })
  const order = { symbol: "BTCUSDT",
side: "BUY",
type: "LIMIT",
quantity: "0.01" }

  assert.equal(await broker.placeOrder({ order }), result)
  assert.deepEqual(calls, [["createOrder", order]])
})

test("passes through shared Broker order rejection semantics unchanged", async () => {
  const { client } = createClient()
  const broker = createBinanceBrokerAdapter({
    config,
    brokerFactory: () => client,
  })
  const normalizedError = Object.assign(new Error("Definite order rejection"), {
    code: "DEFINITE_EXCHANGE_FILTER_REJECTED",
    outcomeUnknown: false,
  })
  const rejectedResult = {
    ok: false,
    errors: [normalizedError],
    mutationOutcome: "REJECTED",
  }
  client.createOrder = async () => rejectedResult

  assert.equal(
    await broker.placeOrder({
      order: {
        symbol: "BTCUSDT",
        type: "LIMIT",
      },
    }),
    rejectedResult,
    "Harvester's adapter must not parse or reinterpret provider-specific rejection details.",
  )
})

async function assertMarketMetadataIsMapped(broker) {
  const marketMetadata = await broker.getSymbolFilters({ symbol: "BTCUSDT" })
  assert.equal(marketMetadata.ok, true)
  assert.ok(marketMetadata.data.market instanceof Market)
  assert.ok(marketMetadata.data.tradingRules instanceof TradingRules)
  assert.deepEqual(marketMetadata.data.supportedOrderTypes, ["LIMIT", "LIMIT_MAKER"])
}

test("maps object-shaped application inputs to the broker package methods", async () => {
  const { calls, client, result } = createClient()
  client.getSymbolFilters = async (input) => {
    calls.push(["getSymbolFilters", input])
    return {
      ok: true,
      data: {
        symbol: "BTCUSDT",
        baseAsset: "BTC",
        quoteAsset: "USDT",
        tickSize: "0.01",
        stepSize: "0.00001",
        minQuantity: "0.0001",
        minNotional: "5",
        supportedOrderTypes: ["LIMIT", "LIMIT_MAKER"],
        unvalidatedConstraints: [],
      },
    }
  }
  const broker = createBinanceBrokerAdapter({ config,
brokerFactory: () => client })

  assert.equal(await broker.cancelOrder({ symbol: "BTCUSDT",
orderId: 7 }), result)
  assert.equal(await broker.getOpenOrders({ symbol: "BTCUSDT" }), result)
  assert.equal(await broker.getFills({ symbol: "BTCUSDT",
limit: 10 }), result)
  assert.equal(await broker.getAccountSnapshot(), result)
  assert.equal(await broker.getExchangeMarkets(), result)
  await assertMarketMetadataIsMapped(broker)
  assert.equal(await broker.getPrices({ symbol: "BTCUSDT" }), result)
  const candleRequest = { symbol: "BTCUSDT",
interval: "1m",
limit: 100 }
  assert.equal(await broker.getCandles(candleRequest), result, "Historical candle results must pass through the Harvester adapter unchanged.")
  const onCandle = () => {}
  assert.equal(
    await broker.subscribeForCandles({ symbol: "BTCUSDT",
interval: "1m",
onCandle }),
    result,
    "The live candle subscription result and its unsubscribe handle must pass through the adapter unchanged.",
  )

  assert.deepEqual(calls, [
    ["cancelOrder", { symbol: "BTCUSDT",
orderId: "7" }],
    ["getOpenOrders", { symbol: "BTCUSDT" }],
    ["getFills", { symbol: "BTCUSDT",
limit: 10 }],
    ["getAccountSnapshot"],
    ["getExchangeMarkets"],
    ["getSymbolFilters", { symbol: "BTCUSDT" }],
    ["getPrices", { symbol: "BTCUSDT" }],
    ["getCandles", candleRequest],
    ["subscribeForCandles", { symbol: "BTCUSDT",
interval: "1m",
onCandle }],
  ])
})

test("forwards connection and subscription lifecycle methods", async () => {
  const { calls, client, result } = createClient()
  const broker = createBinanceBrokerAdapter({ config,
brokerFactory: () => client })
  const onPrice = () => {}
  const onEvent = () => {}
  const onObservation = () => {}
  const onStatus = () => {}

  await broker.connect()
  await broker.subscribeForPrices({ symbol: "BTCUSDT",
onPrice })
  await broker.subscribeForUserData({ onEvent,
onObservation,
onStatus })
  await broker.disconnect()

  const userDataCall = calls.find(([method]) => method === "subscribeForUserData")
  assert.equal(userDataCall[1].onStatus, onStatus)
  assert.equal(userDataCall[1].onObservation, onObservation, "The generic broker adapter must forward observation delivery independently from native events.")
  assert.equal(typeof userDataCall[1].onEvent, "function")
  assert.deepEqual(calls.filter(([method]) => method !== "subscribeForUserData"), [
    ["connect"],
    ["subscribeForPrices", { symbol: "BTCUSDT",
onPrice }],
    ["disconnect"],
  ])
  assert.equal(result.ok, true)
})

test("rejects missing credentials and incomplete broker implementations", () => {
  assert.throws(
    () => createBinanceBrokerAdapter({ config: { apiKey: "",
apiSecret: "secret" } }),
    /apiKey/,
  )
  assert.throws(
    () => createBinanceBrokerAdapter({
      config,
      brokerFactory: () => ({ connect() {} }),
    }),
    /missing methods/,
  )
})

test("rejects invalid adapter configuration before constructing the broker", () => {
  assert.throws(() => createBinanceBrokerAdapter(), /config must be an object/)
  assert.throws(
    () => createBinanceBrokerAdapter({
      config: {
        ...config,
        apiSecret: "",
      },
    }),
    /apiSecret/,
  )
  assert.throws(
    () => createBinanceBrokerAdapter({
      config: {
        ...config,
        tradingMode: "sandbox",
      },
    }),
    /tradingMode/,
  )
  assert.throws(
    () => createBinanceBrokerAdapter({
      config,
      brokerFactory: null,
    }),
    /brokerFactory/,
  )
})

test("constructs the default Binance broker client without connecting", () => {
  const broker = createBinanceBrokerAdapter({ config })

  assert.equal(typeof broker.connect, "function")
  assert.equal(typeof broker.disconnect, "function")
  assert.equal(typeof broker.placeOrder, "function")
})

test("returns explicit failures for unavailable or mismatched Binance market metadata", async () => {
  const { client } = createClient()
  const broker = createBinanceBrokerAdapter({
    config,
    brokerFactory: () => client,
  })
  const metadataError = new Error("exchange metadata endpoint unavailable")
  client.getSymbolFilters = async () => ({
    ok: false,
    errors: [metadataError],
  })

  const unavailable = await broker.getSymbolFilters({ symbol: "BTCUSDT" })
  assert.equal(unavailable.ok, false)
  assert.match(unavailable.errors[0].message, /Unable to load Binance market metadata for BTCUSDT/)
  assert.match(unavailable.errors[0].message, /exchange metadata endpoint unavailable/)

  client.getSymbolFilters = async () => ({
    ok: true,
    data: undefined,
  })
  const missing = await broker.getSymbolFilters({ symbol: "BTCUSDT" })
  assert.equal(missing.ok, false)
  assert.match(missing.errors[0].message, /Unable to load Binance market metadata for BTCUSDT/)

  client.getSymbolFilters = async () => ({
    ok: true,
    data: { symbol: "ETHUSDT" },
  })
  const mismatched = await broker.getSymbolFilters({ symbol: "BTCUSDT" })
  assert.equal(mismatched.ok, false)
  assert.match(mismatched.errors[0].message, /metadata symbol does not match BTCUSDT/)
})

test("requires canonical order history to confirm acknowledged cancellations", async () => {
  const { client } = createClient()
  const broker = createBinanceBrokerAdapter({
    config,
    brokerFactory: () => client,
  })
  const order = {
    status: "OPEN",
    brokerOrderId: "12345",
    clientOrderId: "client-12345",
    market: { symbol: "BTCUSDT" },
  }
  client.cancelOrder = async () => ({
    ok: true,
    data: {},
  })
  client.getCanonicalOrderHistory = undefined

  const unavailable = await broker.cancelOrder({ order })
  assert.equal(unavailable.ok, false)
  assert.match(unavailable.errors[0].message, /Canonical order history is required/)

  const historyError = new Error("canonical history unavailable")
  client.getCanonicalOrderHistory = async () => ({
    ok: false,
    errors: [historyError],
  })
  const failedHistory = await broker.cancelOrder({ order })
  assert.equal(failedHistory.ok, false)
  assert.equal(failedHistory.errors[0], historyError)

  client.getCanonicalOrderHistory = async () => ({
    ok: true,
    data: [],
  })
  const missingOrder = await broker.cancelOrder({ order })
  assert.equal(missingOrder.ok, false)
  assert.match(missingOrder.errors[0].message, /not found in canonical order history/)

  client.getCanonicalOrderHistory = async () => ({
    ok: true,
    data: [{
      clientOrderId: order.clientOrderId,
      brokerOrderId: order.brokerOrderId,
    }],
  })
  const confirmed = await broker.cancelOrder({ order })
  assert.equal(confirmed.ok, true)
  assert.equal(confirmed.data.clientOrderId, order.clientOrderId)
})

test("forwards broker-normalized user-data events without reinterpreting them", async () => {
  const { calls, client } = createClient()
  const event = Object.freeze({ eventType: "normalized",
value: "canonical-from-broker" })
  const status = Object.freeze({ type: "ready" })
  client.subscribeForUserData = async ({ onEvent, onStatus }) => {
    calls.push(["subscribeForUserData"])
    onEvent({ event })
    onStatus(status)
    return { ok: true,
data: { disconnect: async () => {} } }
  }
  const received = []
  const statuses = []
  const broker = createBinanceBrokerAdapter({
    config,
    brokerFactory: () => client,
  })

  const result = await broker.subscribeForUserData({
    onEvent: ({ event: receivedEvent }) => received.push(receivedEvent),
    onStatus: (receivedStatus) => statuses.push(receivedStatus),
  })

  assert.equal(result.ok, true)
  assert.deepEqual(received, [event])
  assert.deepEqual(statuses, [status])
})




test("rejects invalid and unacknowledged cancellation identifiers before calling Binance", async () => {
  const { calls, client } = createClient()
  const broker = createBinanceBrokerAdapter({ config,
brokerFactory: () => client })

  const malformed = await broker.cancelOrder({ symbol: "BTCUSDT",
orderId: "not-an-id" })
  const missing = await broker.cancelOrder({ symbol: "BTCUSDT" })
  const unsafe = await broker.cancelOrder({
    symbol: "BTCUSDT",
    orderId: Number.MAX_SAFE_INTEGER + 1,
  })
  const pending = await broker.cancelOrder({
    order: { status: "PENDING",
brokerOrderId: undefined },
  })

  assert.equal(malformed.ok, false)
  assert.equal(missing.ok, false)
  assert.equal(unsafe.ok, false)
  assert.equal(pending.ok, false)
  assert.equal(calls.some(([method]) => method === "cancelOrder"), false)
})


test("exposes canonical order history through the Harvester broker port", async () => {
  const { calls, client, result } = createClient()
  const input = { symbol: "BTCUSDT",
orderId: "12345",
limit: 1 }
  client.getCanonicalOrderHistory = async (request) => {
    calls.push(["getCanonicalOrderHistory", request])
    return result
  }
  const broker = createBinanceBrokerAdapter({ config,
brokerFactory: () => client })

  assert.equal(await broker.getCanonicalOrderHistory(input), result)
  assert.deepEqual(calls, [["getCanonicalOrderHistory", input]])
})

test("exposes canonical order lookup by client order ID through the Harvester broker port", async () => {
  const { calls, client, result } = createClient()
  const input = { symbol: "BTCUSDT",
clientOrderId: "h-client-123" }
  const broker = createBinanceBrokerAdapter({ config,
brokerFactory: () => client })

  assert.equal(await broker.getCanonicalOrder(input), result)
  assert.deepEqual(calls, [["getCanonicalOrder", input]])
})


test("fetches current exchange filters for every metadata request instead of reusing startup rules", async () => {
  const { calls, client } = createClient()
  let minNotional = "5"
  client.getSymbolFilters = async (input) => {
    calls.push(["getSymbolFilters", input])
    return {
      ok: true,
      data: {
        symbol: "BTCUSDT",
        baseAsset: "BTC",
        quoteAsset: "USDT",
        tickSize: "0.01",
        stepSize: "0.00001",
        minQuantity: "0.0001",
        minNotional,
        supportedOrderTypes: ["LIMIT", "LIMIT_MAKER"],
        unvalidatedConstraints: [],
      },
    }
  }
  const broker = createBinanceBrokerAdapter({ config,
brokerFactory: () => client })

  const startupMetadata = await broker.getSymbolFilters({ symbol: "BTCUSDT" })
  minNotional = "10"
  const refreshedMetadata = await broker.getSymbolFilters({ symbol: "BTCUSDT" })

  assert.equal(startupMetadata.data.tradingRules.constraints.find(({ type }) => type === "MIN_NOTIONAL").value.amount, "5", "The first metadata response must preserve the initial exchange minimum notional")
  assert.equal(refreshedMetadata.data.tradingRules.constraints.find(({ type }) => type === "MIN_NOTIONAL").value.amount, "10", "A later request must expose changed exchange rules instead of stale cached constraints")
  assert.deepEqual(calls, [
    ["getSymbolFilters", { symbol: "BTCUSDT" }],
    ["getSymbolFilters", { symbol: "BTCUSDT" }],
  ], "Every metadata request must reach the broker so runtime replacement can validate current exchange rules")
})


test("preserves failed broker cancellation results without querying canonical history", async () => {
  const { client } = createClient()
  const broker = createBinanceBrokerAdapter({
    config,
    brokerFactory: () => client,
  })
  const order = {
    status: "OPEN",
    brokerOrderId: "12345",
    clientOrderId: "client-12345",
    market: { symbol: "BTCUSDT" },
  }
  const notCancelled = {
    ok: false,
    errors: [new Error("cancel request was not acknowledged")],
  }
  client.cancelOrder = async () => notCancelled

  assert.equal(await broker.cancelOrder({ order }), notCancelled)
})

test("preserves the broker NOT_SENT cancellation outcome for Harvester", async () => {
  const { calls, client } = createClient()
  const brokerNotSentResult = {
    ok: false,
    cancellationOutcome: "NOT_SENT",
    errors: [new Error("user-data stream unavailable")],
  }
  client.cancelOrder = async (input) => {
    calls.push(["cancelOrder", input])
    return brokerNotSentResult
  }
  const broker = createBinanceBrokerAdapter({ config,
brokerFactory: () => client })

  const result = await broker.cancelOrder({ symbol: "BTCUSDT",
orderId: 77 })

  assert.equal(result, brokerNotSentResult, "Harvester's adapter must preserve the broker's explicit proof that cancellation was not sent")
  assert.deepEqual(calls, [["cancelOrder", { symbol: "BTCUSDT",
orderId: "77" }]], "The adapter must forward the exact normalized broker cancellation request")
})


test("supports account-wide open-order reads without symbol options", async () => {
  const { calls, client, result } = createClient()
  const broker = createBinanceBrokerAdapter({
    config,
    brokerFactory: () => client,
  })

  assert.equal(await broker.getOpenOrders(), result, "An omitted options object must still perform an account-wide open-order read.")
  assert.deepEqual(calls, [["getOpenOrders", {}]], "The underlying broker must receive an empty options object rather than an undefined argument.")
})




test("preserves an explicitly unknown broker exception without provider-specific reclassification", async () => {
  const { client } = createClient()
  const broker = createBinanceBrokerAdapter({
    config,
    brokerFactory: () => client,
  })
  const unknownError = Object.assign(new Error("Order submission outcome is unknown"), {
    code: -1013,
    outcomeUnknown: true,
  })
  client.createOrder = async () => {
    throw unknownError
  }

  await assert.rejects(
    () => broker.placeOrder({
      order: {
        symbol: "BTCUSDT",
        type: "LIMIT",
      },
    }),
    (error) => error === unknownError,
  )
})


test("leaves normalized dynamic price bounds absent when the provider does not implement the optional method", () => {
  const { client } = createClient()
  delete client.getOrderPriceBounds
  const broker = createBinanceBrokerAdapter({
    config,
    brokerFactory: () => client,
  })

  assert.equal(broker.getOrderPriceBounds, undefined)
})

test("forwards normalized dynamic order-price bounds without provider parsing", async () => {
  const { calls, client, result } = createClient()
  const broker = createBinanceBrokerAdapter({
    config,
    brokerFactory: () => client,
  })

  assert.equal(
    await broker.getOrderPriceBounds({
      symbol: "ADAUSDT",
      side: "SELL",
    }),
    result,
  )
  assert.deepEqual(calls, [[
    "getOrderPriceBounds",
    {
      symbol: "ADAUSDT",
      side: "SELL",
    },
  ]])
})
