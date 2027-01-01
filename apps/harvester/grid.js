import { BROKER_IDS } from "./src/shared/domain/broker-identifiers.js"
import { TRADING_ENVIRONMENTS } from "./src/domain/trading-environment.js"
import { EXTERNAL_ORDERS_POLICIES } from "./src/domain/external-orders-policy.js"

const DEFAULT_GRID_PAIR = Object.freeze({
  enabled: false,
  broker: BROKER_IDS.BINANCE,
  tradingEnvironment: TRADING_ENVIRONMENTS.TESTNET,
  levels: 20,
  gridQuoteSizingAmount: "100",
  fees: Object.freeze({
    makerRate: "0.001",
    takerRate: "0.001",
  }),
  externalOrdersPolicy: EXTERNAL_ORDERS_POLICIES.IGNORE,
  enableVolatilityProtection: false,
})

// HYPEUSDT is not yet registered in token-specification.json. Keep Grid inactive
// until authoritative Binance TESTNET price/quantity precision is available.
export const GRID_CONFIG = Object.freeze({
  enabled: false,
  pairs: Object.freeze({
    BTCUSDT: Object.freeze({
      ...DEFAULT_GRID_PAIR,
      gridQuoteSizingAmount: "500",
      minRangePrice: "70000",
      maxRangePrice: "130000",
    }),
    ETHUSDT: Object.freeze({
      ...DEFAULT_GRID_PAIR,
      gridQuoteSizingAmount: "700",
      minRangePrice: "1500",
      maxRangePrice: "5000",
    }),
    HYPEUSDT: Object.freeze({
      ...DEFAULT_GRID_PAIR,
      gridQuoteSizingAmount: "500",
      enabled: false,
      minRangePrice: "63",
      maxRangePrice: "73",
    }),
  }),
})
