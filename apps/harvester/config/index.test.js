import assert from "node:assert/strict"
import test from "node:test"
import { appConfig } from "./index.js"
import { BROKER_IDS } from "../src/shared/domain/broker-identifiers.js"

test("keeps local SQLite Trading History opt-in independently from MongoDB Ledger", () => {
  assert.equal(appConfig.components.localTradingHistory.enabled, false)
  assert.equal(appConfig.components.ledger.enabled, true)
})

test("defaults every configured strategy pair to the Binance broker", () => {
  const strategyPairs = [
    appConfig.strategies.CG_coinGrabber.pairs,
    appConfig.strategies["legacy-position-reducer"].pairs,
  ]

  for (const pairs of strategyPairs) {
    for (const [symbol, pair] of Object.entries(pairs)) {
      assert.equal(
        pair.broker,
        BROKER_IDS.BINANCE,
        `Configured market ${symbol} must declare Binance as its default execution broker`,
      )
    }
  }
})


test("provides disabled TESTNET Grid presets for BTC and ETH without enabling trading", () => {
  const { grid } = appConfig.strategies
  assert.equal(grid.enabled, false,
    "Grid presets must not activate order placement as a side effect of adding sample pairs.")
  assert.deepEqual(Object.keys(grid.pairs).sort(), ["BTCUSDT", "ETHUSDT"],
    "The operator config must include separate BTCUSDT and ETHUSDT Grid presets.")
  const expectedAmountBySymbol = {
    BTCUSDT: 500,
    ETHUSDT: 700,
  }
  for (const [symbol, pair] of Object.entries(grid.pairs)) {
    assert.equal(pair.enabled, false,
      `${symbol} must remain opt-in until the operator explicitly enables it.`)
    assert.equal(pair.broker, BROKER_IDS.BINANCE,
      `${symbol} must use the configured neutral Binance broker adapter.`)
    assert.equal(pair.tradingEnvironment, "testnet",
      `${symbol} preset must be TESTNET-only by default.`)
    assert.equal(pair.levels, 20,
      `${symbol} preset must use the documented 20-level grid.`)
    assert.equal(pair.amount, expectedAmountBySymbol[symbol],
      `${symbol} preset must use its documented Farmzilla amount input.`)
    assert.equal(pair.makerFee, 0.001,
      `${symbol} preset must use the 0.1% maker fee assumption.`)
    assert.equal(Object.hasOwn(pair, "sizePrecision"), false,
      `${symbol} quantity precision must come from token-specification.json.`)
    assert.equal(pair.takerFee, 0.001,
      `${symbol} preset must use the 0.1% taker fee assumption.`)
  }
})
