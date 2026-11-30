import test from "node:test"
import assert from "node:assert/strict"
import { Asset, Commission, Fill, Market, Money, Quantity } from "@coinzilla/entities"
import { Portfolio } from "../../portfolio/portfolio.js"
import { RecoveryLedger } from "./recovery-ledger.js"
import { calculateRecoverySellPlan } from "./recovery-sell-plan.js"
import { evaluateRecoveryCompletion } from "./recovery-completion.js"
import { updateTradingAccounting } from "../../../use-cases/update-trading-accounting.js"

const ada = new Asset({
  id: "asset:ADA",
  code: "ADA",
})
const usdt = new Asset({
  id: "asset:USDT",
  code: "USDT",
})
const market = new Market({
  venue: "binance",
  symbol: "ADAUSDT",
  baseAsset: ada,
  quoteAsset: usdt,
})

function getExecutionTimestamp({ side, tradeId }) {
  if (side === "SELL") {
    return 3
  }
  if (tradeId.endsWith("1")) {
    return 1
  }
  return 2
}

function applyFill({ state, side, tradeId, price, quantity, quoteQuantity, commissionAmount, commissionAsset }) {
  const result = updateTradingAccounting({
    portfolio: state.portfolio,
    recoveryLedger: state.recoveryLedger,
    fill: new Fill({
      tradeId,
      brokerOrderId: `ada-order-${tradeId}`,
      clientOrderId: `ada-client-${tradeId}`,
      market,
      side,
      price: new Money({
        amount: price,
        asset: usdt,
      }),
      quantity: new Quantity({
        amount: quantity,
        asset: ada,
      }),
      quoteQuantity: new Money({
        amount: quoteQuantity,
        asset: usdt,
      }),
      commissions: [new Commission({
        amount: new Money({
          amount: commissionAmount,
          asset: commissionAsset,
        }),
      })],
      commissionStatus: "COMPLETE",
      executedAt: getExecutionTimestamp({ side, tradeId }),
    }),
  })
  assert.equal(result.ok, true, `ADA ${side} fill ${tradeId} must be applied by the real accounting use case.`)
  return result.data
}

function createAdaBuyAccounting() {
  let state = {
    portfolio: new Portfolio(),
    recoveryLedger: RecoveryLedger.empty({ market }),
  }
  state = applyFill({
    state,
    side: "BUY",
    tradeId: "ada-buy-1",
    price: "0.1524",
    quantity: "50",
    quoteQuantity: "7.62",
    commissionAmount: "0.05",
    commissionAsset: ada,
  })
  return applyFill({
    state,
    side: "BUY",
    tradeId: "ada-buy-2",
    price: "0.1519",
    quantity: "50",
    quoteQuantity: "7.595",
    commissionAmount: "0.05",
    commissionAsset: ada,
  })
}

function applyAdaSell({ state, price, quoteQuantity, commissionAmount, tradeId }) {
  return applyFill({
    state,
    side: "SELL",
    tradeId,
    price,
    quantity: "99.8",
    quoteQuantity,
    commissionAmount,
    commissionAsset: usdt,
  })
}

function completionFor(state) {
  const position = state.portfolio.getPosition({ marketId: market.id })
  return evaluateRecoveryCompletion({
    sellOrderFullyFilled: true,
    spent: state.recoveryLedger.buyCost,
    netSellProceeds: state.recoveryLedger.netSellProceeds,
    activeQuantity: position.baseQuantity.amount,
    keepQuantity: "0",
    minProfit: "0.05",
  })
}

test("ADA recovery SELL planner protects the 0.05 USDT target with real BUY accounting, tick rounding, and actual 0.1% SELL commission", () => {
  const initial = createAdaBuyAccounting()
  const initialPosition = initial.portfolio.getPosition({ marketId: market.id })
  assert.equal(initialPosition.baseQuantity.amount, "99.9", "Two 50 ADA BUYs with 0.05 ADA commission each must leave 99.9 ADA owned.")
  assert.equal(initial.recoveryLedger.buyCost, "15.215", "Recovery cost basis must equal 7.62 + 7.595 USDT from the real ADA BUY fills.")

  const plan = calculateRecoverySellPlan({
    activeQuantity: initialPosition.baseQuantity.amount,
    keepQuantity: "0",
    positionSpent: initial.recoveryLedger.buyCost,
    saleProceeds: "0",
    minProfit: "0.05",
    feeRate: "0.001",
    priceTickSize: "0.0001",
    quantityStepSize: "0.1",
  })
  assert.equal(plan.quantity, "99.8", "The actual domain planner must produce the valid 0.1-step SELL quantity after base-fee reserve.")
  assert.equal(plan.price, "0.1532", "The domain planner must round the required net-profit price up to the next 0.0001 ADA price tick.")
  assert.equal(plan.requiredNetProceeds, "15.265", "The planner must require full 15.215 USDT cost plus the configured 0.05 USDT net profit.")

  const historicalLowerTick = applyAdaSell({
    state: initial,
    price: "0.1531",
    quoteQuantity: "15.27938",
    commissionAmount: "0.01527938",
    tradeId: "ada-sell-lower-tick",
  })
  const lowerCompletion = completionFor(historicalLowerTick)
  assert.equal(historicalLowerTick.recoveryLedger.netSellProceeds, "15.26410062", "Historical gross proceeds less the actual 0.1% quote commission must equal 15.26410062 USDT.")
  assert.equal(lowerCompletion.realizedNetProfit, "0.04910062", "The historical 0.1531 SELL must reproduce the proven 0.00089938 USDT profit shortfall.")
  assert.equal(lowerCompletion.eligible, false, "The historical one-tick-lower SELL must not meet the 0.05 USDT target.")
  assert.equal(lowerCompletion.reason, "RECOVERY_PROFIT_TARGET_NOT_MET_CONTINUE_RECOVERY", "The historical shortfall must remain in recovery rather than complete.")

  const plannedSell = applyAdaSell({
    state: initial,
    price: plan.price,
    quoteQuantity: "15.28936",
    commissionAmount: "0.01528936",
    tradeId: "ada-sell-domain-plan",
  })
  const plannedCompletion = completionFor(plannedSell)
  const remainingPosition = plannedSell.portfolio.getPosition({ marketId: market.id })
  assert.equal(plannedSell.recoveryLedger.netSellProceeds, "15.27407064", "The planned SELL's gross proceeds less actual 0.1% commission must be 15.27407064 USDT net.")
  assert.equal(plannedCompletion.realizedNetProfit, "0.05907064", "The domain-generated price must realize at least the configured 0.05 USDT profit.")
  assert.equal(plannedCompletion.eligible, false, "Residual inventory must prevent false completion even when the profit target is met.")
  assert.equal(plannedCompletion.reason, "RESIDUAL_INVENTORY_REQUIRES_SELL_THROUGH", "The remaining 0.1 ADA must be classified for sell-through, not completed or paused.")
  assert.equal(remainingPosition.baseQuantity.amount, "0.1", "Selling the planned 99.8 ADA must leave the known 0.1 ADA residual.")
})
