import { StrategyId } from "../../../shared/domain/strategy-ids.js"
import test from "node:test"
import assert from "node:assert/strict"
import { Asset, Market, Money, Quantity } from "@coinzilla/entities"
import { Position } from "../../../domain/portfolio/position.js"

const baseAsset = new Asset({
  id: "asset:BTC",
  code: "BTC",
})
const quoteAsset = new Asset({
  id: "asset:USDT",
  code: "USDT",
})
const market = new Market({
  venue: "binance",
  symbol: "BTCUSDT",
  baseAsset,
  quoteAsset,
})

test("normalizes historical Recovery Seller Position ownership without rewriting its stable key", () => {
  const historicalPositionId = '["market:binance:BTCUSDT","RS_recoverySeller"]'
  const historicalPosition = new Position({
    positionId: historicalPositionId,
    strategyId: "RS_recoverySeller",
    market,
    baseQuantity: new Quantity({
      amount: "2",
      asset: baseAsset,
    }),
    quoteNetCashFlow: new Money({
      amount: "-200",
      asset: quoteAsset,
    }),
    spent: new Money({
      amount: "200",
      asset: quoteAsset,
    }),
  })

  assert.equal(
    historicalPosition.strategyId,
    StrategyId.LEGACY_POSITION_REDUCER,
    "Historical persisted strategy ownership must normalize to the canonical LPR identity.",
  )
  assert.equal(
    historicalPosition.positionId,
    historicalPositionId,
    "The original historical Position key must remain unchanged for existing references and audit provenance.",
  )
  assert.equal(
    Position.empty({
      market,
      strategyId: "RS_recoverySeller",
    }).positionId,
    Position.empty({
      market,
      strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    }).positionId,
    "New Position IDs created through a historical alias must use the canonical LPR identity.",
  )
})
