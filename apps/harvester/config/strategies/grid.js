import { BROKER_IDS } from "../../src/shared/domain/broker-identifiers.js"
import { TRADING_ENVIRONMENTS } from "../../src/domain/trading-environment.js"
import { EXTERNAL_ORDERS_POLICIES } from "../../src/domain/external-orders-policy.js"

const DEFAULT_GRID_PAIR = Object.freeze({
  enabled: false,
  broker: BROKER_IDS.BINANCE,
  tradingEnvironment: TRADING_ENVIRONMENTS.TESTNET,
  levels: 20,
  amount: 100,
  makerFee: 0.001,
  takerFee: 0.001,
  precision: 5,
  externalOrdersPolicy: EXTERNAL_ORDERS_POLICIES.IGNORE,
  enableVolatilityProtection: false,
})

export const GRID_CONFIG = Object.freeze({
  enabled: false,
  pairs: Object.freeze({
    BTCUSDT: Object.freeze({
      ...DEFAULT_GRID_PAIR,
      amount: 500,
      minRangePrice: 70000,
      maxRangePrice: 130000,
      sizePrecision: 6,
    }),
    ETHUSDT: Object.freeze({
      ...DEFAULT_GRID_PAIR,
      amount: 700,
      minRangePrice: 1500,
      maxRangePrice: 5000,
      sizePrecision: 5,
    }),
  }),
})
