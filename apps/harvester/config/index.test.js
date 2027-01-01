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
      if (pair.broker !== undefined) {
        assert.equal(
          pair.broker,
          BROKER_IDS.BINANCE,
          `Configured market ${symbol} must use a supported default execution broker`,
        )
      }
    }
  }
})


test("validates Grid market configuration without coupling tests to operator-selected symbols", () => {
  const { grid } = appConfig.strategies
  assert.equal(typeof grid.enabled, "boolean")
  assert.ok(grid.pairs && typeof grid.pairs === "object" && !Array.isArray(grid.pairs))

  for (const [symbol, pair] of Object.entries(grid.pairs)) {
    assert.ok(pair && typeof pair === "object" && !Array.isArray(pair), ${symbol} must be a market configuration object.)
    assert.equal(typeof pair.enabled, "boolean")
    assert.ok(["testnet", "live", "both"].includes(pair.tradingEnvironment))

    if (pair.enabled) {
      assert.equal(pair.broker, BROKER_IDS.BINANCE)
      assert.equal(Number.isInteger(pair.levels) && pair.levels > 0, true)
      assert.match(pair.gridQuoteSizingAmount, /^\\d+(?:\\.\\d+)?$/)
      assert.deepEqual(Object.keys(pair.fees).sort(), ["makerRate", "takerRate"])
      assert.match(pair.fees.makerRate, /^\\d+(?:\\.\\d+)?$/)
      assert.match(pair.fees.takerRate, /^\\d+(?:\\.\\d+)?$/)
    }
  }
})
