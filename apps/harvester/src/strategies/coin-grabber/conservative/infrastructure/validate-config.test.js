import assert from "node:assert/strict"
import test from "node:test"
import { appConfig } from "../../../../../config/index.js"
import { BROKER_IDS } from "../../../../shared/domain/broker-identifiers.js"
import { validateConservativeConfiguration } from "./validate-config.js"

test("accepts known broker selectors and rejects unknown selectors on Conservative markets", () => {
  const config = structuredClone(appConfig)
  const pairs = Object.values(config.strategies.CG_coinGrabber.pairs)
  for (const pair of pairs) {
    pair.pricePrecision = 8
    pair.quantityPrecision = 8
  }
  const [pair] = pairs
  pair.broker = BROKER_IDS.BINANCE
  assert.doesNotThrow(() => validateConservativeConfiguration(config))
  pair.broker = "bitunix"
  assert.throws(
    () => validateConservativeConfiguration(config),
    /\.broker.*binance/i,
  )
})

test("allows Harvester startup without Conservative Coin Grabber", () => {
  const config = structuredClone(appConfig)
  config.strategies.CG_coinGrabber = {
    enabled: false,
    pairs: {
      FUTUREUSDT: {
        enabled: true,
      },
    },
  }
  assert.doesNotThrow(() => validateConservativeConfiguration(config))
})
