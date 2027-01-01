import assert from "node:assert/strict"
import test from "node:test"
import { tradingPairs } from "./cg-coin-grabber.js"
import { EXTERNAL_ORDERS_POLICIES } from "./src/domain/external-orders-policy.js"
import { BROKER_IDS } from "./src/shared/domain/broker-identifiers.js"
import { TRADING_ENVIRONMENTS } from "./src/domain/trading-environment.js"

const livePairFeeRates = {
  ADAFDUSD: {
    makerRate: "0",
    takerRate: "0.00075",
  },
  LINKFDUSD: {
    makerRate: "0",
    takerRate: "0.00075",
  },
  WLDFDUSD: {
    makerRate: "0",
    takerRate: "0.00075",
  },
  ZROFDUSD: {
    makerRate: "0",
    takerRate: "0.001",
  },
}

test("every CG market shares the common broker and execution policies", () => {
  for (const [symbol, pair] of Object.entries(tradingPairs)) {
    assert.equal(pair.broker, BROKER_IDS.BINANCE, `${symbol} must use the default Binance broker.`)
    assert.equal(pair.enableVolatilityProtection, false, `${symbol} must preserve the common volatility-protection setting.`)
    assert.equal(pair.externalOrdersPolicy, EXTERNAL_ORDERS_POLICIES.IGNORE, `${symbol} must preserve the common external-orders policy.`)
  }
})

test("CG markets inherit enabled TESTNET defaults and override only when needed", () => {
  for (const [symbol, pair] of Object.entries(tradingPairs)) {
    assert.equal(typeof pair.enabled, "boolean", `${symbol} must resolve its enabled setting.`)
    assert.ok(
      Object.values(TRADING_ENVIRONMENTS).includes(pair.tradingEnvironment),
      `${symbol} must resolve a supported trading environment.`,
    )
  }

  assert.equal(tradingPairs.LINKUSDT.enabled, true)
  assert.equal(tradingPairs.LINKUSDT.tradingEnvironment, TRADING_ENVIRONMENTS.TESTNET)
  assert.equal(tradingPairs.SOLFDUSD.enabled, false)
  assert.equal(tradingPairs.SOLFDUSD.tradingEnvironment, TRADING_ENVIRONMENTS.TESTNET)
  assert.equal(tradingPairs.LINKFDUSD.enabled, true)
  assert.equal(tradingPairs.LINKFDUSD.tradingEnvironment, TRADING_ENVIRONMENTS.LIVE)
  assert.equal(tradingPairs.ADAFDUSD.enabled, false)
  assert.equal(tradingPairs.ADAFDUSD.tradingEnvironment, TRADING_ENVIRONMENTS.LIVE)
})

test("every configured TESTNET pair uses 0.1% maker and taker commission", () => {
  const testnetPairs = Object.entries(tradingPairs).filter(([, pair]) =>
    pair.tradingEnvironment === TRADING_ENVIRONMENTS.TESTNET)

  assert.ok(testnetPairs.length > 0, "The configuration must contain TESTNET pairs.")
  for (const [symbol, pair] of testnetPairs) {
    assert.equal(pair.fees.makerRate, "0.001", `${symbol} TESTNET maker commission must be 0.1%.`)
    assert.equal(pair.fees.takerRate, "0.001", `${symbol} TESTNET taker commission must be 0.1%.`)
  }
})

test("TESTNET fee alignment does not change configured LIVE pair rates", () => {
  const livePairs = Object.fromEntries(
    Object.entries(tradingPairs)
      .filter(([, pair]) => pair.tradingEnvironment === TRADING_ENVIRONMENTS.LIVE)
      .map(([symbol, pair]) => [symbol, {
        makerRate: pair.fees.makerRate,
        takerRate: pair.fees.takerRate,
      }]),
  )

  assert.deepEqual(livePairs, livePairFeeRates)
})
