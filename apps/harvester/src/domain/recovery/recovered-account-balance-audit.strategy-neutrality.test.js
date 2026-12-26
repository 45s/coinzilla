import assert from "node:assert/strict"
import test from "node:test"
import { Asset, Market } from "@coinzilla/entities"
import { StrategyId } from "../../shared/domain/strategy-ids.js"
import { createMarketContext } from "./recovered-account-balance-audit.js"

const market = new Market({
  venue: "binance",
  symbol: "BTCUSDT",
  baseAsset: new Asset({
    id: "binance:BTC",
    code: "BTC",
  }),
  quoteAsset: new Asset({
    id: "binance:USDT",
    code: "USDT",
  }),
})

function createPosition({ strategyId, quantity, quoteCashFlow }) {
  return {
    market,
    strategyId,
    totalBaseQuantity: { amount: quantity },
    quoteNetCashFlow: { amount: quoteCashFlow },
  }
}

test("account-wide recovery balance audit includes every strategy-owned Position", () => {
  const positions = [
    createPosition({
      strategyId: StrategyId.COIN_GRABBER,
      quantity: "1",
      quoteCashFlow: "-10",
    }),
    createPosition({
      strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
      quantity: "2",
      quoteCashFlow: "-20",
    }),
    createPosition({
      strategyId: StrategyId.LEGACY_POSITION_REDUCER,
      quantity: "3",
      quoteCashFlow: "-30",
    }),
  ]
  const recoveredState = {
    portfolio: {
      value: { positions },
      getPosition: ({ marketId, strategyId }) => positions.find((position) =>
        position.market.id === marketId && position.strategyId === strategyId
      ),
    },
    orderRegistry: { orders: [] },
  }

  const result = createMarketContext({
    recoveredState,
    markets: [market],
    targetMarket: market,
  })

  assert.equal(
    result.expectedDeltas.get("BTC"),
    "6",
    "The account audit must include base inventory from Conservative, Aggressive, and LPR Positions.",
  )
  assert.equal(
    result.expectedDeltas.get("USDT"),
    "-60",
    "The account audit must include quote cash flow from every strategy Position.",
  )
})
