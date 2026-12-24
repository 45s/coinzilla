import { EXTERNAL_ORDERS_POLICIES } from "../../../../../src/domain/external-orders-policy.js"
import { TRADING_ENVIRONMENTS } from "../../../../../src/domain/trading-environment.js"

/**
 * Small deterministic strategy configuration owned by the simple-cycle test.
 * It intentionally does not import or mirror the operator-maintained market map.
 */
export const simpleCyclePairConfig = Object.freeze({
  enabled: true,
  tradingEnvironment: TRADING_ENVIRONMENTS.TESTNET,
  enableVolatilityProtection: false,
  externalOrdersPolicy: EXTERNAL_ORDERS_POLICIES.IGNORE,
  minProfit: 0.01,
  makerPercent: 0,
  takerPercent: 0,
  legacyPosition: Object.freeze({
    invested: 12,
    quantity: 20,
  }),
  sellQuantity: 2.5,
  investment: 7,
  orderQuantity: 12,
  priceStepPercent: 0.3,
})
