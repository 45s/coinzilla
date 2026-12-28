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
