import { TRADING_ENVIRONMENTS } from "./src/domain/trading-environment.js";
import { EXTERNAL_ORDERS_POLICIES } from "./src/domain/external-orders-policy.js";
import { BROKER_IDS } from "./src/shared/domain/broker-identifiers.js";

const commonLegacyPositionReducerFields = {
  enabled: true,
  broker: BROKER_IDS.BINANCE,
  tradingEnvironment: TRADING_ENVIRONMENTS.TESTNET,
  enableVolatilityProtection: false,
  externalOrdersPolicy: EXTERNAL_ORDERS_POLICIES.IGNORE,
  minProfit: 0.01,
  fees: {
    makerRate: "0.001",
    takerRate: "0.001"
  },
};

/**
 * Operator-authorized Legacy Position Reducer markets.
 *
 * Configured entries declare a historical legacy basis and permitted sell
 * quantity; they do not prove current Spot custody or available inventory.
 */
export const legacyPositionReducerPairs = {
  LINEAUSDT: {
    ...commonLegacyPositionReducerFields,
    legacyPosition: {
      invested: 400,
      quantity: 25000,
    },
    sellQuantity: 10,
    investmentLimit: "100",
    orderQuantity: "7000",
    priceStepPercent: 0.5,
  },
  ARBUSDT: {
    ...commonLegacyPositionReducerFields,
    legacyPosition: {
      invested: 231,
      quantity: 400,
    },
    sellQuantity: 0.1,
    investmentLimit: "100",
    orderQuantity: "100",
    priceStepPercent: 0.3,
  },
  ADAUSDT: {
    ...commonLegacyPositionReducerFields,
    legacyPosition: {
      invested: 100,
      quantity: 100,
    },
    sellQuantity: 0.1,
    investmentLimit: "100",
    orderQuantity: "100",
    priceStepPercent: 0.3,
  },
};
