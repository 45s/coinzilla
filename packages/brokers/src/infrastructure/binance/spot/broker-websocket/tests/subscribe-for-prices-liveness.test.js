import assert from "node:assert/strict"
import test from "node:test"
import { BinanceSdkBroker } from "../broker.js"
import { createFakeStreamsClient } from "../test-helpers/fake-broker-clients.js"
import { FakeClock } from "../test-helpers/fake-clock.js"
import { flush } from "../test-helpers/streams-client-fixtures.js"

function createBroker(dependencies = {}) {
  const streams = createFakeStreamsClient()
  const broker = new BinanceSdkBroker({
    apiKey: "test",
    apiSecret: "test",
    tradingMode: "testnet",
  }, {
    marketClientFactory: () => streams,
    ...dependencies,
  })
  return {
    broker,
    streams,
  }
}

function createAggTrade(lastTradeId) {
  return {
    e: "aggTrade",
    E: 100,
    T: 100,
    s: "BTCUSDT",
    p: "65000.10",
    q: "0.25",
    m: true,
    M: false,
    a: 10,
    f: lastTradeId,
    l: lastTradeId,
  }
}

function createRollingTicker(lastTradeId) {
  return {
    e: "1hTicker",
    E: 150,
    s: "BTCUSDT",
    L: lastTradeId,
  }
}

test("uses ticker trade IDs to detect and resubscribe a stalled aggTrade stream", async () => {
  const clock = new FakeClock()
  const { broker, streams } = createBroker({
    setTimeoutFn: clock.setTimeout.bind(clock),
    clearTimeoutFn: clock.clearTimeout.bind(clock),
    nowFn: () => clock.now,
    marketStreamStallTimeoutMs: 50,
  })
  broker.connected = true
  const result = await broker.subscribeForPrices({
    symbol: "BTCUSDT",
    onPrice: () => {},
  })

  assert.equal(result.ok, true)
  assert.deepEqual(
    streams.calls,
    [
      {
        method: "subscribe",
        stream: "btcusdt@aggTrade",
      },
      {
        method: "subscribe",
        stream: "!ticker_1h@arr",
      },
    ],
    "price subscriptions must include one independent all-market ticker activity stream",
  )

  streams.emit("btcusdt@aggTrade", createAggTrade(10))
  streams.emit("!ticker_1h@arr", createRollingTicker(11))
  clock.advanceBy(49)
  assert.equal(
    streams.calls.length,
    2,
    "the broker must allow a grace period for the matching aggregate trade event",
  )
  clock.advanceBy(1)
  await flush()

  assert.deepEqual(
    streams.calls.slice(2),
    [
      {
        method: "unsubscribe",
        stream: "btcusdt@aggTrade",
      },
      { method: "subscribe",
        stream: "btcusdt@aggTrade" },
    ],
    "only the stalled symbol's aggTrade stream must be resubscribed",
  )

  streams.emit("btcusdt@aggTrade", createAggTrade(11))
  await result.data.unsubscribe()
  assert.equal(
    streams.listenerCount,
    0,
    "unsubscribing a price feed must remove both aggTrade and shared ticker listeners",
  )
})


test("publishes immutable exchange-neutral health transitions", async () => {
  const clock = new FakeClock()
  const { broker, streams } = createBroker({
    setTimeoutFn: clock.setTimeout.bind(clock),
    clearTimeoutFn: clock.clearTimeout.bind(clock),
    nowFn: () => clock.now,
    marketStreamStallTimeoutMs: 50,
  })
  Object.defineProperty(streams, "diagnostics", {
    get: () => ({ connectionGeneration: 7 }),
  })
  broker.connected = true
  const snapshots = []
  const prices = []
  const result = await broker.subscribeForPrices({
    symbol: "BTCUSDT",
    onPrice: (price) => prices.push(price),
    onHealth: (snapshot) => snapshots.push(snapshot),
  })

  assert.equal(snapshots[0].status, "OBSERVING")
  assert.equal(snapshots[0].symbol, "BTCUSDT")
  assert.equal(snapshots[0].connectionGeneration, 7)
  streams.emit("btcusdt@aggTrade", createAggTrade(10))
  streams.emit("!ticker_1h@arr", createRollingTicker(10))
  assert.equal(snapshots.at(-1).status, "HEALTHY", "Independent ticker evidence at or behind aggTrade confirms a healthy logical stream.")
  streams.emit("!ticker_1h@arr", createRollingTicker(11))
  assert.equal(snapshots.at(-1).status, "DEGRADED")
  assert.equal(Object.isFrozen(snapshots.at(-1)), true)

  clock.advanceBy(50)
  await flush()
  assert.equal(snapshots.some(({ status }) => status === "RECOVERING"), true)
  assert.equal(snapshots.at(-1).status, "RECOVERING")

  streams.emit("btcusdt@aggTrade", createAggTrade(11))
  assert.equal(snapshots.at(-1).status, "RECOVERED")
  assert.equal(prices.length, 2)
  await result.data.unsubscribe()
})

test("health observer failures never interrupt price delivery", async () => {
  const { broker, streams } = createBroker()
  broker.connected = true
  const prices = []
  let observerCalls = 0
  const result = await broker.subscribeForPrices({
    symbol: "BTCUSDT",
    onPrice: (price) => prices.push(price),
    onHealth: () => {
      observerCalls += 1
      throw new Error("observer failure")
    },
  })
  streams.emit("btcusdt@aggTrade", createAggTrade(10))
  streams.emit("!ticker_1h@arr", createRollingTicker(11))
  assert.equal(observerCalls, 2, "The observer is invoked for initial and transition snapshots.")
  assert.equal(prices.length, 1, "A throwing observer must not interrupt price delivery.")
  await result.data.unsubscribe()
})


test("publishes bounded recovery exhaustion as unhealthy market health", async () => {
  const clock = new FakeClock()
  const { broker, streams } = createBroker({
    setTimeoutFn: clock.setTimeout.bind(clock),
    clearTimeoutFn: clock.clearTimeout.bind(clock),
    nowFn: () => clock.now,
    marketStreamStallTimeoutMs: 50,
    marketStreamMaxRecoveryAttempts: 1,
  })
  broker.connected = true
  const snapshots = []
  const result = await broker.subscribeForPrices({
    symbol: "BTCUSDT",
    onPrice: () => {},
    onHealth: (snapshot) => snapshots.push(snapshot),
  })
  streams.emit("btcusdt@aggTrade", createAggTrade(10))
  streams.emit("!ticker_1h@arr", createRollingTicker(11))
  clock.advanceBy(50)
  await flush()
  streams.emit("!ticker_1h@arr", createRollingTicker(12))

  assert.equal(snapshots.at(-1).status, "UNHEALTHY")
  assert.equal(snapshots.at(-1).recoveryAttempts, 1)
  await result.data.unsubscribe()
})


test("treats unavailable transport generation diagnostics as unknown", async () => {
  const { broker, streams } = createBroker()
  Object.defineProperty(streams, "diagnostics", {
    get() {
      throw new Error("diagnostics unavailable")
    },
  })
  broker.connected = true
  const snapshots = []
  const result = await broker.subscribeForPrices({
    symbol: "BTCUSDT",
    onPrice: () => {},
    onHealth: (snapshot) => snapshots.push(snapshot),
  })
  assert.equal(snapshots[0].connectionGeneration, undefined)
  await result.data.unsubscribe()
})
