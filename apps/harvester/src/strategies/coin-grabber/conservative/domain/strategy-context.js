import {
  addDecimal,
  assertDecimalString,
  compareDecimal,
  maxDecimal,
  subtractDecimal,
} from "@coinzilla/utils"
import { normalizeFinancialConfiguration } from "../../../../shared/domain/financial-configuration.js"
import { Portfolio } from "../../../../domain/portfolio/portfolio.js"
import { StrategyId } from "../../../../shared/domain/strategy-ids.js"
import { hasActiveOrder, hasActivePosition } from "./state-predicates.js"

function getRequiredRuleAmount({ marketMetadata, type }) {
  const rule = marketMetadata.tradingRules.constraints.find((item) =>
    item.type === type && item.status === "SUPPORTED")
  if (!rule?.value || typeof rule.value.amount !== "string") {
    throw new Error(`Required exchange trading rule is unavailable: ${type}`)
  }
  assertDecimalString({ value: rule.value.amount,
field: type })
  if (compareDecimal({ left: rule.value.amount,
right: "0" }) <= 0) {
    throw new RangeError(`Exchange trading rule must be positive: ${type}`)
  }
  return rule.value.amount
}

function getOptionalRuleAmount({ marketMetadata, type }) {
  const rule = marketMetadata.tradingRules.constraints.find((item) =>
    item.type === type && item.status === "SUPPORTED")
  if (!rule) {return undefined}
  if (!rule.value || typeof rule.value.amount !== "string") {
    throw new Error(`Supported exchange trading rule has no amount: ${type}`)
  }
  assertDecimalString({ value: rule.value.amount,
field: type })
  return compareDecimal({ left: rule.value.amount,
right: "0" }) > 0
    ? rule.value.amount
    : undefined
}

function validateMarketPriceInput(marketPrice) {
  if (!marketPrice || typeof marketPrice.symbol !== "string") {
    throw new TypeError("Conservative strategy requires a validated marketPrice")
  }
}

function validatePairConfigInput(pairConfig) {
  if (!pairConfig || typeof pairConfig !== "object" || Array.isArray(pairConfig)) {
    throw new TypeError("Conservative strategy requires pairConfig")
  }
  normalizeFinancialConfiguration(pairConfig)
}

function validateSettingsInput(settings) {
  if (!settings || typeof settings !== "object" || Array.isArray(settings)) {
    throw new TypeError("Conservative strategy requires settings")
  }
}

function validatePortfolioInput(portfolio) {
  if (!(portfolio instanceof Portfolio)) {
    throw new TypeError("Conservative strategy requires a Portfolio")
  }
}

function validateMarketMetadataInput({
  marketMetadata,
  marketPrice,
}) {
  if (!marketMetadata?.market || marketMetadata.market.symbol !== marketPrice.symbol) {
    throw new TypeError("Conservative strategy requires matching canonical market metadata")
  }
  if (!marketMetadata?.tradingRules?.constraints || !Array.isArray(marketMetadata.tradingRules.constraints)) {
    throw new TypeError("Conservative strategy requires normalized exchange trading rules")
  }
}

function validateActiveOrdersInput(activeOrders) {
  if (!Array.isArray(activeOrders)) {
    throw new TypeError("Conservative strategy activeOrders must be an array")
  }
}

function validateStrategyInputShape(input) {
  validateMarketPriceInput(input.marketPrice)
  validatePairConfigInput(input.pairConfig)
  validateSettingsInput(input.settings)
  validatePortfolioInput(input.portfolio)
  validateMarketMetadataInput({
    marketMetadata: input.marketMetadata,
    marketPrice: input.marketPrice,
  })
  validateActiveOrdersInput(input.activeOrders)
}
function resolveStrategyExchangeFilters({ marketMetadata }) {
  return {
    priceTickSize: getRequiredRuleAmount({
      marketMetadata,
      type: "PRICE_INCREMENT",
    }),
    quantityStepSize: getRequiredRuleAmount({
      marketMetadata,
      type: "QUANTITY_INCREMENT",
    }),
    minQuantity: getRequiredRuleAmount({
      marketMetadata,
      type: "MIN_QUANTITY",
    }),
    minNotional: getRequiredRuleAmount({
      marketMetadata,
      type: "MIN_NOTIONAL",
    }),
    minPrice: getOptionalRuleAmount({
      marketMetadata,
      type: "MIN_PRICE",
    }),
    maxPrice: getOptionalRuleAmount({
      marketMetadata,
      type: "MAX_PRICE",
    }),
    maxQuantity: getOptionalRuleAmount({
      marketMetadata,
      type: "MAX_QUANTITY",
    }),
    maxNotional: getOptionalRuleAmount({
      marketMetadata,
      type: "MAX_NOTIONAL",
    }),
  }
}

function getAggregateActiveSellQuantity({ activeOrders, symbol } = {}) {
  let total = "0"
  for (const order of activeOrders) {
    const isActiveOwnedSell = order?.market?.symbol === symbol &&
      order.side === "SELL" &&
      ["PENDING", "OPEN", "PARTIALLY_FILLED", "UNKNOWN"].includes(order.status)
    if (!isActiveOwnedSell) {
      continue
    }
    const remainingQuantity = order.remainingQuantity?.amount
    assertDecimalString({
      value: remainingQuantity,
      field: "active owned SELL remainingQuantity",
    })
    if (compareDecimal({
      left: remainingQuantity,
      right: "0",
    }) < 0) {
      throw new RangeError("Active owned SELL remainingQuantity cannot be negative")
    }
    total = addDecimal({
      left: total,
      right: remainingQuantity,
    })
  }
  return total
}

function resolveStrategyActiveOrderFlags({
  activeOrders,
  symbol,
}) {
  return {
    hasActiveBuy: hasActiveOrder({
      activeOrders,
      symbol,
      side: "BUY",
    }),
    hasActiveSell: hasActiveOrder({
      activeOrders,
      symbol,
      side: "SELL",
    }),
    aggregateActiveSellQuantity: getAggregateActiveSellQuantity({
      activeOrders,
      symbol,
    }),
    hasUnacknowledgedRecoverySell: activeOrders.some((order) =>
      order?.market?.symbol === symbol &&
      order.side === "SELL" &&
      (order.status === "PENDING" || order.status === "UNKNOWN")),
  }
}

export function validateStrategyInput(input) {
  validateStrategyInputShape(input)
  const {
    marketPrice,
    pairConfig,
    portfolio,
    marketMetadata,
    activeOrders,
  } = input
  const exchangeFilters = resolveStrategyExchangeFilters({ marketMetadata })
  const activeOrderFlags = resolveStrategyActiveOrderFlags({
    activeOrders,
    symbol: marketPrice.symbol,
  })
  return {
    marketPrice,
    pairConfig,
    portfolio,
    marketMetadata,
    activeOrders,
    ...exchangeFilters,
    ...activeOrderFlags,
  }
}

function validateRecoveryAccounting({
  recoveryLedger,
  position,
  activeQuantity,
  positionSpent,
  ledger,
}) {
  if (recoveryLedger && position &&
      compareDecimal({
        left: ledger.buyCost,
        right: positionSpent,
      }) !== 0) {
    throw new Error("Conservative Position.spent and legacy RecoveryLedger cost mirror diverged")
  }
  if (hasActivePosition({ activeQuantity }) &&
      compareDecimal({
        left: positionSpent,
        right: "0",
      }) <= 0) {
    throw new Error("Conservative active inventory has no Position.spent recovery basis")
  }
  if (!position &&
      (compareDecimal({
         left: ledger.buyCost,
         right: "0",
       }) > 0 ||
       compareDecimal({
         left: ledger.netSellProceeds,
         right: "0",
       }) > 0)) {
    throw new Error("Conservative RecoveryLedger has cycle accounting without an active Position")
  }
}

export function resolveAccountingState({
  context,
  recoveryLedger,
}) {
  const { portfolio, marketPrice, marketMetadata, pairConfig } = context
  const position = portfolio.getPosition({
    symbol: marketPrice.symbol,
    strategyId: StrategyId.COIN_GRABBER,
  })
  const activeQuantity = position?.quantity.amount ?? "0"
  const positionSpent = position?.spent.amount ?? "0"
  const ledger = recoveryLedger ?? {
    buyCost: "0",
    netSellProceeds: "0",
  }
  if (recoveryLedger && recoveryLedger.market?.id !== marketMetadata.market.id) {
    throw new Error("Conservative RecoveryLedger market does not match strategy market")
  }
  if ((hasActivePosition({ activeQuantity }) ||
       compareDecimal({
         left: positionSpent,
         right: "0",
       }) > 0) && !recoveryLedger) {
    throw new Error("Conservative active Position requires its recovery proceeds ledger")
  }
  validateRecoveryAccounting({
    recoveryLedger,
    position,
    activeQuantity,
    positionSpent,
    ledger,
  })
  return {
    position,
    activeQuantity,
    positionSpent,
    ledger,
    outstandingRecovery: maxDecimal({
      left: "0",
      right: subtractDecimal({
        left: positionSpent,
        right: ledger.netSellProceeds,
      }),
    }),
    keepQuantity: String(pairConfig.keepQuantity),
    recoveryLedger,
  }
}
