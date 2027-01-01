import {
  assertDecimalString,
  compareDecimal,
  roundDecimalToIncrement,
} from "@coinzilla/utils"
import { StrategyId } from "../../../shared/domain/strategy-ids.js"

export { createSellAction }

function getPriceTickSize({ marketMetadata }) {
  const { constraints: rules } = marketMetadata.tradingRules ?? {}
  if (!Array.isArray(rules)) {
    throw new TypeError("Legacy Position Reducer SELL submission requires normalized exchange trading rules")
  }
  const matches = rules.filter((rule) => rule.type === "PRICE_INCREMENT")
  if (matches.length !== 1 || matches[0].status !== "SUPPORTED") {
    throw new Error("Legacy Position Reducer SELL submission requires one supported PRICE_INCREMENT rule")
  }
  const amount = matches[0].value?.amount
  assertDecimalString({
    value: amount,
    field: "PRICE_INCREMENT",
  })
  if (compareDecimal({
    left: amount,
    right: "0",
  }) <= 0) {
    throw new RangeError("PRICE_INCREMENT must be greater than zero")
  }
  return amount
}

function createSellAction({ sellDecision, snapshot, marketPrice, marketMetadata, minProfit }) {
  if (sellDecision.decision?.outcome !== "SUBMIT") {
    return undefined
  }
  const { orderIntent } = sellDecision
  if (!orderIntent?.plan || orderIntent.side !== "SELL") {
    throw new TypeError("Legacy Position Reducer SELL policy returned an incomplete order intent")
  }
  assertDecimalString({
    value: minProfit,
    field: "pairConfig.minProfit",
  })
  assertDecimalString({
    value: orderIntent.plan.price,
    field: "sellPlan.price",
  })
  // The profitable plan price is a minimum SELL limit, not a market-price
  // trigger. A below-target market must still receive a resting SELL at that
  // minimum; a higher market may improve the submitted limit without weakening
  // any of the planner's independent profitability gates.
  const sellLimitPrice = compareDecimal({
    left: marketPrice.price,
    right: orderIntent.plan.price,
  }) > 0
    ? marketPrice.price
    : orderIntent.plan.price
  const price = roundDecimalToIncrement({
    value: sellLimitPrice,
    increment: getPriceTickSize({
      marketMetadata,
    }),
    direction: "up",
  })
  if (compareDecimal({
    left: price,
    right: orderIntent.plan.price,
  }) < 0) {
    throw new Error("Legacy Position Reducer SELL execution price fell below its planned profitability target")
  }
  return Object.freeze({
    ...orderIntent,
    plan: Object.freeze({
      ...orderIntent.plan,
      minProfit,
    }),
    side: "SELL",
    purpose: "RECOVERY_SELL",
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    positionId: snapshot.cycleState.positionId,
    cycleId: snapshot.cycleState.cycleId,
    price,
  })
}
