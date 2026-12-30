import { StrategyId } from "../../../../shared/domain/strategy-ids.js"
import nodeTest from "node:test"
export const test = (...args) => nodeTest(`[strategy.test.js] ${  args[0]}`, ...args.slice(1))
import {
  Asset,
  Commission,
  Fill,
  Market,
  Money,
  Quantity
} from "@coinzilla/entities"
import { Portfolio } from "../../../../domain/portfolio/portfolio.js"
import { RecoveryLedger } from "./recovery-ledger.js"
import { evaluateConservativeStrategy } from "./strategy.js"
import { evaluateRecoveryCompletion } from "./recovery-completion.js"

export const baseAsset = new Asset({ id: "asset:DOGE",
code: "DOGE" })
export const quoteAsset = new Asset({ id: "asset:USDT",
code: "USDT" })
export const market = new Market({ venue: "binance",
symbol: "DOGEUSDT",
baseAsset,
quoteAsset })
export const marketMetadata = {
  market,
  orderType: "LIMIT_MAKER",
  tradingRules: {
    constraints: [
      { type: "PRICE_INCREMENT",
status: "SUPPORTED",
value: { amount: "0.001" } },
      { type: "QUANTITY_INCREMENT",
status: "SUPPORTED",
value: { amount: "1" } },
      { type: "MIN_QUANTITY",
status: "SUPPORTED",
value: { amount: "1" } },
      { type: "MIN_NOTIONAL",
status: "SUPPORTED",
value: { amount: "5" } },
    ],
  },
}
export const pairConfig = {
  priceStepPercent: 0.05,
  orderQuantity: "100",
  keepQuantity: 1,
  minProfit: 0.01,
  fees: {
    makerRate: "0",
    takerRate: "0.00075"
  },
}
export const settings = {}
export const marketPrice = { symbol: "DOGEUSDT",
price: "0.100",
timestamp: 100 }

export function makeBoughtState({ quoteCommission = "0" } = {}) {
  const fill = new Fill({
    tradeId: "buy-1",
    brokerOrderId: "order-1",
    market,
    side: "BUY",
    price: new Money({ amount: "0.1",
asset: quoteAsset }),
    quantity: new Quantity({ amount: "100",
asset: baseAsset }),
    quoteQuantity: new Money({ amount: "10",
asset: quoteAsset }),
    commissions: quoteCommission === "0" ? [] : [
      new Commission({ amount: new Money({ amount: quoteCommission,
asset: quoteAsset }) }),
    ],
    commissionStatus: "COMPLETE",
  })
  const {portfolio} = new Portfolio().applyFill({ fill,
strategyId: StrategyId.COIN_GRABBER })
  const recoveryLedger = RecoveryLedger.empty({ market }).applyFill({ fill,
strategyId: StrategyId.COIN_GRABBER }).ledger
  return { portfolio,
recoveryLedger }
}

export function withExchangeRuleOverrides({
  rule,
  quantityIncrement,
  minimumNotional,
  includeMinQuantity = true
}) {
  if (rule.type === "QUANTITY_INCREMENT" ||
      (includeMinQuantity && rule.type === "MIN_QUANTITY")) {
    return { ...rule,
value: { amount: quantityIncrement } }
  }
  if (rule.type === "MIN_NOTIONAL") {
    return { ...rule,
value: { amount: minimumNotional } }
  }
  return rule
}

export function createDustMarketMetadata({
  market: dustMarket,
  priceIncrement,
  quantityIncrement,
  minQuantity,
  minNotional
}) {
  return {
    market: dustMarket,
    orderType: "LIMIT",
    tradingRules: {
      constraints: [
        { type: "PRICE_INCREMENT",
status: "SUPPORTED",
value: { amount: priceIncrement } },
        { type: "QUANTITY_INCREMENT",
status: "SUPPORTED",
value: { amount: quantityIncrement } },
        { type: "MIN_QUANTITY",
status: "SUPPORTED",
value: { amount: minQuantity } },
        { type: "MIN_NOTIONAL",
status: "SUPPORTED",
value: { amount: minNotional } },
      ],
    },
  }
}

export function applyDustFill({
  state,
  market: dustMarket,
  baseAsset: dustBaseAsset,
  side,
  tradeId,
  brokerOrderId,
  price,
  quantity,
  quoteQuantity,
  commissionAmount,
  commissionAsset
}) {
  const fill = new Fill({
    tradeId,
    brokerOrderId,
    market: dustMarket,
    side,
    price: new Money({ amount: price,
asset: quoteAsset }),
    quantity: new Quantity({ amount: quantity,
asset: dustBaseAsset }),
    quoteQuantity: new Money({ amount: quoteQuantity,
asset: quoteAsset }),
    commissions: commissionAmount === "0" ? [] : [
      new Commission({ amount: new Money({ amount: commissionAmount,
asset: commissionAsset }) }),
    ],
    commissionStatus: "COMPLETE",
  })
  return {
    portfolio: state.portfolio.applyFill({
      fill,
      strategyId: StrategyId.COIN_GRABBER,
    }).portfolio,
    recoveryLedger: state.recoveryLedger.applyFill({
      fill,
      strategyId: StrategyId.COIN_GRABBER,
    }).ledger,
  }
}

export function createDogeDustScenario() {
  const dustBaseAsset = new Asset({ id: "asset:DOGE",
code: "DOGE" })
  const dustMarket = new Market({ venue: "binance",
symbol: "DOGEUSDT",
baseAsset: dustBaseAsset,
quoteAsset })
  const metadata = createDustMarketMetadata({
    market: dustMarket,
    priceIncrement: "0.00001",
    quantityIncrement: "1",
    minQuantity: "1",
    minNotional: "5",
  })
  let state = {
    portfolio: new Portfolio(),
    recoveryLedger: RecoveryLedger.empty({ market: dustMarket }),
  }
  for (const [tradeId, price, quote] of [
    ["221733", "0.07157", "28.628"],
    ["221736", "0.07153", "28.612"],
    ["221738", "0.07149", "28.596"],
  ]) {
    state = applyDustFill({
      state,
      market: dustMarket,
      baseAsset: dustBaseAsset,
      side: "BUY",
      tradeId,
      brokerOrderId: `DOGE-BUY-${tradeId}`,
      price,
      quantity: "400",
      quoteQuantity: quote,
      commissionAmount: "0.4",
      commissionAsset: dustBaseAsset,
    })
  }
  for (const [tradeId, quantity, quote, commission] of [
    ["221990", "278", "19.9743", "0.0199743"],
    ["221991", "918", "65.9583", "0.0659583"],
  ]) {
    state = applyDustFill({
      state,
      market: dustMarket,
      baseAsset: dustBaseAsset,
      side: "SELL",
      tradeId,
      brokerOrderId: "1276698",
      price: "0.07185",
      quantity,
      quoteQuantity: quote,
      commissionAmount: commission,
      commissionAsset: quoteAsset,
    })
  }
  return { ...state,
metadata }
}

export function createZroDustScenario() {
  const dustBaseAsset = new Asset({ id: "asset:ZRO",
code: "ZRO" })
  const dustMarket = new Market({ venue: "binance",
symbol: "ZROUSDT",
baseAsset: dustBaseAsset,
quoteAsset })
  const metadata = createDustMarketMetadata({
    market: dustMarket,
    priceIncrement: "0.001",
    quantityIncrement: "0.01",
    minQuantity: "0.01",
    minNotional: "5",
  })
  let state = {
    portfolio: new Portfolio(),
    recoveryLedger: RecoveryLedger.empty({ market: dustMarket }),
  }
  for (const [tradeId, price, quote] of [
    ["11658", "1.604", "8.02"],
    ["11659", "1.603", "8.015"],
    ["11660", "1.602", "8.01"],
    ["11661", "1.601", "8.005"],
    ["11662", "1.6", "8"],
    ["11663", "1.599", "7.995"],
    ["11664", "1.598", "7.99"],
    ["11665", "1.597", "7.985"],
  ]) {
    state = applyDustFill({
      state,
      market: dustMarket,
      baseAsset: dustBaseAsset,
      side: "BUY",
      tradeId,
      brokerOrderId: `ZRO-BUY-${tradeId}`,
      price,
      quantity: "5",
      quoteQuantity: quote,
      commissionAmount: "0.005",
      commissionAsset: dustBaseAsset,
    })
  }
  state = applyDustFill({
    state,
    market: dustMarket,
    baseAsset: dustBaseAsset,
    side: "SELL",
    tradeId: "11666",
    brokerOrderId: "727904",
    price: "1.606",
    quantity: "39.91",
    quoteQuantity: "64.09546",
    commissionAmount: "0.06409546",
    commissionAsset: quoteAsset,
  })
  return { ...state,
metadata,
market: dustMarket }
}



export { StrategyId, Portfolio, RecoveryLedger, evaluateConservativeStrategy, evaluateRecoveryCompletion, baseAsset, quoteAsset, market, marketMetadata, pairConfig, settings, marketPrice, makeBoughtState, withExchangeRuleOverrides, createDustMarketMetadata, applyDustFill, createDogeDustScenario, createZroDustScenario }
