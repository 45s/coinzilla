// Historical RS_* values are stable HSR identifiers, not strategy identities.
const historicalConfigFieldIds = [
  "RS_STRATEGY.enabled",
  "RS_STRATEGY.pairs",
  "RS_PAIR.enabled",
  "RS_PAIR.tradingEnvironment",
  "RS_PAIR.enableVolatilityProtection",
  "RS_PAIR.externalOrdersPolicy",
  "RS_PAIR.orderQuantity",
  "RS_PAIR.investment",
  "RS_PAIR.investmentLimit",
  "RS_PAIR.sellQuantity",
  "RS_PAIR.legacyPosition.invested",
  "RS_PAIR.legacyPosition.quantity",
  "RS_PAIR.minProfit",
  "RS_PAIR.priceStepPercent",
  "RS_PAIR.makerPercent",
  "RS_PAIR.takerPercent",
  "RS_PAIR.fees.makerRate",
  "RS_PAIR.fees.takerRate",
  "RS_MARKET.pricePrecision",
  "RS_MARKET.quantityPrecision",
]

export const LPR_CONFIG_FIELD_IDS = Object.freeze([
  ...historicalConfigFieldIds,
  ...historicalConfigFieldIds.map((id) => id.replace(/^RS_/, "LPR_")),
])
