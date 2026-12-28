import { EXTERNAL_ORDERS_POLICIES } from "./src/domain/external-orders-policy.js";
import { BROKER_IDS } from "./src/shared/domain/broker-identifiers.js";
import { TRADING_ENVIRONMENTS } from "./src/domain/trading-environment.js";

const commonCoinGrabberFields = {
  enabled: true,
  broker: BROKER_IDS.BINANCE,
  tradingEnvironment: TRADING_ENVIRONMENTS.TESTNET,
  enableVolatilityProtection: false,
  externalOrdersPolicy: EXTERNAL_ORDERS_POLICIES.IGNORE,
};

/**
 * Operator-maintained CG coin-grabber market configuration.
 *
 * Keep one entry per symbol. TESTNET is the default trading environment;
 * LIVE markets and disabled markets override the shared defaults explicitly.
 * TRADING_MODE selects entries by tradingEnvironment: TESTNET includes TESTNET
 * and BOTH; LIVE includes LIVE and BOTH.
 */
export const tradingPairs = {
  LINKUSDT: {
    ...commonCoinGrabberFields,
    investment: 200,
    orderQuantity: 2,
    keepQuantity: 0.01,
    minProfit: 0.1,
    priceStepPercent: 0.3,
    makerPercent: 0.1,
    takerPercent: 0.1,
  },
  LINKFDUSD: {
    ...commonCoinGrabberFields,
    tradingEnvironment: TRADING_ENVIRONMENTS.LIVE,
    investment: 200,
    orderQuantity: 2,
    keepQuantity: 0.01,
    minProfit: 0.01,
    priceStepPercent: 0.3,
    makerPercent: 0,
    takerPercent: 0.075,
  },
  ZROUSDT: {
    ...commonCoinGrabberFields,
    investment: 100,
    orderQuantity: 5,
    keepQuantity: 0.01,
    minProfit: 0.01,
    priceStepPercent: 0.05,
    makerPercent: 0.1,
    takerPercent: 0.1,
  },
  ZROFDUSD: {
    ...commonCoinGrabberFields,
    tradingEnvironment: TRADING_ENVIRONMENTS.LIVE,
    investment: 120,
    orderQuantity: 5,
    keepQuantity: 0.01,
    minProfit: 0.01,
    priceStepPercent: 0.3,
    makerPercent: 0,
    takerPercent: 0.1,
  },
  DOGEUSDT: {
    ...commonCoinGrabberFields,
    investment: 100,
    orderQuantity: 400,
    keepQuantity: 1,
    minProfit: 0.01,
    priceStepPercent: 0.05,
    makerPercent: 0.1,
    takerPercent: 0.1,
  },
  SOLFDUSD: {
    ...commonCoinGrabberFields,
    enabled: false,
    investment: 100,
    orderQuantity: 1,
    keepQuantity: 0,
    minProfit: 0.1,
    priceStepPercent: 0.05,
    makerPercent: 0.1,
    takerPercent: 0.1,
  },
  ADAUSDT: {
    ...commonCoinGrabberFields,
    investment: 200,
    orderQuantity: 50,
    keepQuantity: 0,
    minProfit: 0.05,
    priceStepPercent: 0.3,
    makerPercent: 0.1,
    takerPercent: 0.1,
  },
  ADAFDUSD: {
    ...commonCoinGrabberFields,
    enabled: false,
    tradingEnvironment: TRADING_ENVIRONMENTS.LIVE,
    investment: 120,
    orderQuantity: 30,
    keepQuantity: 0.1,
    minProfit: 0.01,
    priceStepPercent: 0.3,
    makerPercent: 0,
    takerPercent: 0.075,
  },
  WLDFDUSD: {
    ...commonCoinGrabberFields,
    tradingEnvironment: TRADING_ENVIRONMENTS.LIVE,
    investment: 100,
    orderQuantity: 20,
    keepQuantity: 0.1,
    minProfit: 0.01,
    priceStepPercent: 0.5,
    makerPercent: 0,
    takerPercent: 0.075,
  },
};
