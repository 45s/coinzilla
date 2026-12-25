import assert from "node:assert/strict"
import test from "node:test"
import { Asset, Market } from "@coinzilla/entities"
import { StrategyId } from "../../shared/domain/strategy-ids.js"
import { createMarketContext } from "./recovered-account-balance-audit.js"

function makeMarket(symbol = "BTCUSDT") {
  return new Market({
    venue: "binance",
    symbol,
    baseAsset: new Asset({
      id: "binance:BTC",
      code: "BTC",
    }),
    quoteAsset: new Asset({
      id: "binance:USDT",
      code: "USDT",
    }),
  })
}

function makeRecoveredState() {
  return {
    portfolio: {
      value: { positions: [] },
      getPosition: () => undefined,
    },
    orderRegistry: { orders: [] },
  }
}

test("recovered market audit builds exact market indexes without inventing positions", () => {
  const market = makeMarket()
  const result = createMarketContext({
    recoveredState: makeRecoveredState(),
    markets: [market],
    targetMarket: market,
  })
  assert.equal(result.marketsById.get(market.id), market)
  assert.equal(result.marketsBySymbol.get("BTCUSDT"), market)
  assert.equal(result.expectedDeltas.size, 0)
  assert.equal(result.strategyPositionsChecked, 0)
})

test("recovered market audit rejects duplicate canonical symbols", () => {
  const market = makeMarket()
  const duplicate = new Market({
    venue: "binance",
    symbol: market.symbol,
    baseAsset: market.baseAsset,
    quoteAsset: market.quoteAsset,
  })
  assert.throws(
    () => createMarketContext({
      recoveredState: makeRecoveredState(),
      markets: [market, duplicate],
    }),
    /Duplicate canonical Market metadata/,
  )
})

test("recovered market audit aggregates every strategy Position without enumerating strategy IDs", () => {
  const market = makeMarket()
  const positions = [
    {
      market,
      strategyId: StrategyId.COIN_GRABBER,
      totalBaseQuantity: { amount: "1" },
      quoteNetCashFlow: { amount: "-10" },
    },
    {
      market,
      strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
      totalBaseQuantity: { amount: "2" },
      quoteNetCashFlow: { amount: "-20" },
    },
    {
      market,
      strategyId: StrategyId.LEGACY_POSITION_REDUCER,
      totalBaseQuantity: { amount: "3" },
      quoteNetCashFlow: { amount: "-30" },
    },
  ]
  const recoveredState = {
    portfolio: {
      value: { positions },
      getPosition: () => undefined,
    },
    orderRegistry: { orders: [] },
  }

  const result = createMarketContext({
    recoveredState,
    markets: [market],
    targetMarket: market,
  })

  assert.equal(result.expectedDeltas.get("BTC"), "6")
  assert.equal(result.expectedDeltas.get("USDT"), "-60")
  assert.equal(result.strategyPositionsChecked, 3)
})
