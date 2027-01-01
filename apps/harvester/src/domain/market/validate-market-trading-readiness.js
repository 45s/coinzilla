import { normalizeFinancialConfiguration } from "../../shared/domain/financial-configuration.js"
import { readMarketTradingRules } from "./read-market-trading-rules.js"
import {
  compareDecimal,
  roundDecimalToIncrement
} from "@coinzilla/utils"

function validatePositivePairSettings({ pairConfig }) {
  normalizeFinancialConfiguration(pairConfig)
}

function validateEffectiveOrderQuantity({
  symbol,
  pairConfig,
  market,
  constraints
}) {
  const quantityIncrement = constraints.get("QUANTITY_INCREMENT").value.amount
  const effectiveOrderQuantity = roundDecimalToIncrement({
    value: String(pairConfig.orderQuantity),
    increment: quantityIncrement,
    direction: "down",
  })
  if (compareDecimal({
    left: effectiveOrderQuantity,
    right: constraints.get("MIN_QUANTITY").value.amount,
  }) < 0) {
    throw new RangeError(
      `Configured orderQuantity for ${symbol} (${market.baseAsset.code}) is below exchange MIN_QUANTITY after step rounding`,
    )
  }

  const maxQuantity = constraints.get("MAX_QUANTITY")
  if (maxQuantity?.status === "SUPPORTED" &&
      compareDecimal({
        left: effectiveOrderQuantity,
        right: maxQuantity.value.amount,
      }) > 0) {
    throw new RangeError(
      `Configured orderQuantity for ${symbol} (${market.baseAsset.code}) exceeds exchange MAX_QUANTITY after step rounding`,
    )
  }
}

function validateInvestment({
  symbol,
  pairConfig,
  market,
  constraints
}) {
  if (compareDecimal({
    left: String(pairConfig.investmentLimit),
    right: constraints.get("MIN_NOTIONAL").value.amount,
  }) < 0) {
    throw new RangeError(
      `Configured investment for ${symbol} (${market.quoteAsset.code}) is below exchange MIN_NOTIONAL`,
    )
  }
}

function resolveRequiredOrderType({
  symbol,
  pairConfig,
  supportedOrderTypes
}) {
  const orderType = compareDecimal({
    left: pairConfig.fees.makerRate,
    right: "0"
  }) === 0 ? "LIMIT_MAKER" : "LIMIT"
  if (!supportedOrderTypes.includes(orderType)) {
    throw new Error(`Exchange does not support required ${orderType} orders for ${symbol}`)
  }
  return orderType
}

/**
 * Validate that one enabled pair has the exchange metadata required to plan
 * Conservative spot LIMIT orders. This is a pure domain policy.
 */
export function validateMarketTradingReadiness({
  symbol,
  pairConfig,
  marketMetadata,
} = {}) {
  if (typeof symbol !== "string" || !symbol.trim()) {
    throw new TypeError("validateMarketTradingReadiness requires a symbol")
  }
  if (!pairConfig || typeof pairConfig !== "object" || Array.isArray(pairConfig)) {
    throw new TypeError("validateMarketTradingReadiness requires pairConfig")
  }
  if (!marketMetadata || typeof marketMetadata !== "object" || Array.isArray(marketMetadata)) {
    throw new TypeError("validateMarketTradingReadiness requires marketMetadata")
  }

  const metadata = readMarketTradingRules({
    symbol,
    marketMetadata,
  })
  const { constraints } = metadata
  validatePositivePairSettings({ pairConfig })
  validateEffectiveOrderQuantity({
    symbol,
    pairConfig,
    market: metadata.market,
    constraints,
  })
  validateInvestment({
    symbol,
    pairConfig,
    market: metadata.market,
    constraints,
  })
  const orderType = resolveRequiredOrderType({
    symbol,
    pairConfig,
    supportedOrderTypes: metadata.supportedOrderTypes,
  })

  return Object.freeze({
    market: metadata.market,
    tradingRules: metadata.tradingRules,
    supportedOrderTypes: Object.freeze([...metadata.supportedOrderTypes]),
    unvalidatedConstraints: Object.freeze(metadata.unvalidatedConstraints.map((constraint) =>
      Object.freeze({ ...constraint })
    )),
    orderType,
  })
}
