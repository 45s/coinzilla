import { defineScenario } from "../../../shared/define-scenario.js"
import { recoverySellerPairs } from "../../../../../rs-recovery-seller.js"
import {
  RUNTIME_FIXTURE,
  RUNTIME_CUSTOM_CONFIG_INPUT,
} from "../../scenarios/runtime-factory.js"

const configuredPair = recoverySellerPairs.ARBUSDT

const input = Object.freeze({
  ...RUNTIME_CUSTOM_CONFIG_INPUT,
  symbol: "ARBUSDT",
  baseAssetCode: "ARB",
  quoteAssetCode: "USDT",
  marketPrice: "1",
  initialBuyPrice: "1",
  investment: configuredPair.investment,
  orderQuantity: configuredPair.orderQuantity,
  sellQuantity: configuredPair.sellQuantity,
  legacyInvested: configuredPair.legacyPosition.invested,
  legacyQuantity: configuredPair.legacyPosition.quantity,
  minProfit: configuredPair.minProfit,
  priceStepPercent: configuredPair.priceStepPercent,
  makerPercent: configuredPair.makerPercent,
  takerPercent: configuredPair.takerPercent,
  priceIncrement: "0.0001",
  quantityIncrement: "0.1",
  minQuantity: "0.1",
  minNotional: "5",
  pricePrecision: 4,
  quantityPrecision: 1,
})

const graph = {
  startNodeId: "graph-parent-root",
  maxTransitions: 1,
  nodes: [
    {
      id: "graph-parent-root",
      kind: "STATE",
      label: "RS configuration loaded — no order submitted",
    },
    {
      id: "buy-order-submitted",
      kind: "TERMINAL",
      label: "Market price received — RS BUY order submitted",
    },
  ],
  transitions: [
    {
      id: "market-price-triggers-buy",
      from: "graph-parent-root",
      to: "buy-order-submitted",
      eventType: "MARKET_TICK",
    },
  ],
}

const testFile = "apps/harvester/test/scenarios/recovery-seller/market-tick/buy-submission/execution.test.js"
const testTitle = "RS-RUNTIME-GRAPH-001 loads RS configuration without orders and submits one BUY on the first market tick"

export const recoverySellerGraphMarketTickScenario = defineScenario({
  id: "RS-RUNTIME-GRAPH-001",
  family: "RS-RUNTIME",
  name: "Configured ARB initial BUY",
  description: "RS loads the operator-configured ARBUSDT pair directly from recoverySellerPairs. Loading configuration submits no order. A simulated market-price event at 1 USDT is then sent through the production Harvester runtime and the resulting RS decision and order evidence are captured.",
  priority: "P0",
  authority: [
    "apps/harvester/docs/domain/recovery-seller-domain-specification.md",
    "issue-2076: HSR graph execution and production isolation",
  ],
  layer: "APPLICATION",
  configFields: [
    "RS_PAIR.enabled",
    "RS_PAIR.tradingEnvironment",
    "RS_PAIR.enableVolatilityProtection",
    "RS_PAIR.orderQuantity",
    "RS_PAIR.investment",
    "RS_PAIR.sellQuantity",
    "RS_PAIR.legacyPosition.invested",
    "RS_PAIR.legacyPosition.quantity",
    "RS_PAIR.minProfit",
    "RS_PAIR.priceStepPercent",
    "RS_PAIR.makerPercent",
    "RS_PAIR.takerPercent",
    "RS_MARKET.pricePrecision",
    "RS_MARKET.quantityPrecision",
  ],
  covers: {
    rules: [],
    decisions: [],
    states: [],
    transitions: [],
    invariants: [],
  },
  given: {
    businessSituation: "The configured ARBUSDT Recovery Seller market is loaded before any market price is received.",
    configuration: {
      strategy: "Recovery Seller (RS)",
      symbol: "ARBUSDT",
      tradingEnvironment: "TESTNET (simulated HSR broker; no exchange connection)",
      investment: configuredPair.investment,
      orderQuantity: configuredPair.orderQuantity,
      sellQuantity: configuredPair.sellQuantity,
      minProfit: configuredPair.minProfit,
      priceStepPercent: configuredPair.priceStepPercent,
      makerPercent: configuredPair.makerPercent,
      takerPercent: configuredPair.takerPercent,
      enableVolatilityProtection: configuredPair.enableVolatilityProtection,
      legacyPosition: {
        invested: configuredPair.legacyPosition.invested,
        quantity: configuredPair.legacyPosition.quantity,
      },
      marketPrecision: {
        pricePrecision: 4,
        quantityPrecision: 1,
      },
    },
    initialState: {
      balances: {
        USDT: {
          free: "1000",
          locked: "0",
        },
        ARB: {
          free: String(configuredPair.legacyPosition.quantity),
          locked: "0",
        },
      },
      legacyPosition: {
        symbol: "ARBUSDT",
        invested: String(configuredPair.legacyPosition.invested),
        quantity: String(configuredPair.legacyPosition.quantity),
      },
      exchangePositions: [],
      openOrders: [],
    },
    input,
  },
  when: [{
    type: "MARKET_TICK",
    price: "1",
  }],
  then: {
    buyOrderSubmitted: true,
    buyOrderStatus: "OPEN",
    recoveryBuyOrderStatus: "OPEN",
    recoveryBuyExecutedQuantity: "0",
  },
  mustNot: [
    "submit an order while loading or reading configuration",
    "submit a BUY before the first valid market-price event",
    "replace production Harvester decisions with a synthetic expected result",
    "submit a LIVE or TESTNET exchange order",
    "reuse mutable production state from another graph branch",
  ],
  subcases: [],
  implementation: [
    "apps/harvester/test/scenarios/recovery-seller/executors/production-harvester-runtime.js",
    "apps/harvester/test/scenarios/recovery-seller/executors/production-harvester-runtime-execution.js",
  ],
  test: {
    file: testFile,
    title: testTitle,
  },
  status: "PARTIAL",
  evidence: null,
  executionStatus: "EXECUTABLE",
  executable: true,
  readinessReasons: [],
  inputSchema: RUNTIME_FIXTURE.inputSchema,
  input,
  execution: {
    executorId: "recovery-seller.production-harvester-runtime",
  },
  graph,
})
