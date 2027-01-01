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
    appConfig.strategies.grid.pairs,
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


test("provides disabled Grid presets with approved maker/taker fees and preserved sizing", () => {
  const { grid } = appConfig.strategies
  assert.equal(grid.enabled, false, "Grid stays inactive until an enabled pair has authoritative market metadata")
  assert.deepEqual(Object.keys(grid.pairs).sort(), ["BTCUSDT", "ETHUSDT", "HYPEUSDT"])

  for (const [symbol, pair] of Object.entries(grid.pairs)) {
    assert.equal(pair.broker, BROKER_IDS.BINANCE)
    assert.equal(pair.tradingEnvironment, "testnet")
    assert.deepEqual(pair.fees, {
      makerRate: "0.001",
      takerRate: "0.001",
    }, `${symbol} must use the same fee configuration shape as CG-C and LPR.`)
  }

  assert.equal(grid.pairs.BTCUSDT.enabled, false)
  assert.equal(grid.pairs.ETHUSDT.enabled, false)
  assert.equal(grid.pairs.HYPEUSDT.enabled, false, "HYPE cannot be enabled until its market precision metadata is registered")
  assert.equal(grid.pairs.HYPEUSDT.minRangePrice, "63")
  assert.equal(grid.pairs.HYPEUSDT.maxRangePrice, "73")
  assert.equal(grid.pairs.BTCUSDT.gridQuoteSizingAmount, "500")
  assert.equal(grid.pairs.ETHUSDT.gridQuoteSizingAmount, "700")
  assert.equal(grid.pairs.HYPEUSDT.gridQuoteSizingAmount, "500")
})
