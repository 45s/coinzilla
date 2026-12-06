import { defineScenario } from "../../../shared/define-scenario.js"
import {
  RUNTIME_FIXTURE,
  RUNTIME_CUSTOM_CONFIG_INPUT,
} from "../../scenarios/runtime-factory.js"

const input = Object.freeze({
  ...RUNTIME_CUSTOM_CONFIG_INPUT,
  // Keep legacy exposure below the per-pair investment limit so the initial BUY is eligible.
  sellQuantity: 0.01,
  legacyInvested: 0.01,
  legacyQuantity: 0.01,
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
  name: "load RS pair configuration, then submit the initial BUY when market price arrives",
  description: "RS starts with its ADAUSDT pair settings loaded and no open orders. Configuration loading must not trade. When the first market-price event arrives at the configured BUY price, the real Recovery Seller runtime must submit one BUY order.",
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
    "RS_PAIR.externalOrdersPolicy",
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
    businessSituation: "The RS strategy is enabled for ADAUSDT. Its pair configuration is loaded before any market price is received.",
    configuration: {
      strategy: "Recovery Seller (RS)",
      symbol: "ADAUSDT",
      tradingEnvironment: "BOTH (isolated HSR simulation only)",
      investment: 80,
      orderQuantity: 6,
      sellQuantity: 0.01,
      keepQuantity: 1,
      minProfit: 0.2,
      priceStepPercent: 0.05,
      makerPercent: 0,
      takerPercent: 0,
      enableVolatilityProtection: false,
      externalOrdersPolicy: "BLOCK",
      legacyPosition: {
        invested: 0.01,
        quantity: 0.01,
      },
      exchangeFilters: {
        priceIncrement: "0.01",
        quantityIncrement: "0.1",
        minQuantity: "0.1",
        minNotional: "5",
        pricePrecision: 2,
        quantityPrecision: 1,
      },
    },
    initialState: {
      balances: {
        USDT: {
          free: "1000",
          locked: "0",
        },
        ADA: {
          free: "0",
          locked: "0",
        },
      },
      legacyPosition: {
        symbol: "ADAUSDT",
        invested: "0.01",
        quantity: "0.01",
      },
      exchangePositions: [],
      openOrders: [],
    },
    input,
  },
  when: [{
    type: "MARKET_TICK",
    price: "2",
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
