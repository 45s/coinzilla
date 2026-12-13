import { Asset, CanonicalOrder, Market, Money, Quantity } from "@coinzilla/entities"
import { StrategyId } from "../../src/shared/domain/strategy-ids.js"
import { Position } from "../../src/domain/portfolio/position.js"
import { RecoveryLedger } from "../../src/strategies/coin-grabber/conservative/domain/recovery-ledger.js"

function createMarket() {
  const baseAsset = new Asset({
    id: "asset:BTC",
    code: "BTC",
  })
  const quoteAsset = new Asset({
    id: "asset:USDT",
    code: "USDT",
  })
  return {
    baseAsset,
    quoteAsset,
    market: new Market({
      venue: "binance",
      symbol: "BTCUSDT",
      baseAsset,
      quoteAsset,
    }),
  }
}

function createPosition({ market, baseAsset, quoteAsset, buyCost, activeQuantity }) {
  return new Position({
    positionId: "conservative-position-1",
    strategyId: StrategyId.COIN_GRABBER,
    market,
    baseQuantity: new Quantity({
      amount: activeQuantity,
      asset: baseAsset,
    }),
    freeBaseQuantity: new Quantity({
      amount: "0",
      asset: baseAsset,
    }),
    quoteNetCashFlow: new Money({
      amount: "0",
      asset: quoteAsset,
    }),
    spent: new Money({
      amount: buyCost,
      asset: quoteAsset,
    }),
  })
}

function createRecoveryLedger({ market, buyCost, netSellProceeds }) {
  return new RecoveryLedger({
    market,
    buyCost,
    netSellProceeds,
    appliedFillIds: ["fill-1"],
    appliedFillFingerprints: [
      {
        id: "fill-1",
        fingerprint: "canonical-fill-fingerprint-1",
      },
    ],
  })
}

function createTerminalSellOrder({ market, baseAsset, activeQuantity }) {
  const quantity = new Quantity({
    amount: activeQuantity,
    asset: baseAsset,
  })
  return new CanonicalOrder({
    clientOrderId: "recovery-sell-1",
    brokerOrderId: "broker-recovery-sell-1",
    market,
    side: "SELL",
    type: "MARKET",
    originalQuantity: quantity,
    executedQuantity: quantity,
    status: "FILLED",
  })
}

function createDurableStore(appendedFacts) {
  return {
    append: async (fact) => {
      appendedFacts.push(fact)
      return {
        ok: true,
        data: {
          durable: true,
        },
      }
    },
  }
}

export function createRecoveryCycleRecorderFixture({
  eligible = true,
  pause = false,
  reason = "RECOVERY_PROFIT_TARGET_NOT_MET_CONTINUE_RECOVERY",
  buyCost = "10",
  netSellProceeds = "11",
  minProfit = "0.01",
  activeQuantity = "1",
  keepQuantity = "0",
  freeQuantity = activeQuantity,
} = {}) {
  const { baseAsset, quoteAsset, market } = createMarket()
  const position = createPosition({
    market,
    baseAsset,
    quoteAsset,
    buyCost,
    activeQuantity,
  })
  const recoveryLedger = createRecoveryLedger({
    market,
    buyCost,
    netSellProceeds,
  })
  const sellOrder = createTerminalSellOrder({
    market,
    baseAsset,
    activeQuantity,
  })
  const completion = {
    eligible,
    pause,
    reason,
    realizedNetProfit: recoveryLedger.realizedNetProfit,
    activeQuantity,
    keepQuantity,
    freeQuantity,
    minProfit,
    dust: {
      disposition: "EXCHANGE_DUST",
      remainingQuantity: "0",
    },
  }
  const appendedFacts = []
  return {
    market,
    position,
    recoveryLedger,
    sellOrder,
    completion,
    minProfit,
    operationalStateStore: createDurableStore(appendedFacts),
    appendedFacts,
  }
}
