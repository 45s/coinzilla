import { defineScenario } from "../../../shared/define-scenario.js"
import {
  RUNTIME_FIXTURE,
  RUNTIME_SELL_SUBMISSION_INPUT,
} from "../../scenarios/runtime-factory.js"

const input = Object.freeze({
  ...RUNTIME_SELL_SUBMISSION_INPUT,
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
  description: "RS starts with its ADA-independent ZROUSDT pair settings loaded and no open orders. Configuration loading must not trade. When the first market-price event arrives at the configured BUY price, the real Recovery Seller runtime must submit one BUY order.",
  priority: "P0",
  authority: [
    "apps/harvester/docs/domain/recovery-seller-domain-specification.md",
    "issue-2076: HSR graph execution and production isolation",
  ],
  layer: "APPLICATION",
  configFields: [
    "investment",
    "orderQuantity",
    "sellQuantity",
    "keepQuantity",
    "minProfit",
    "priceStepPercent",
    "makerPercent",
    "takerPercent",
    "enableVolatilityProtection",
    "externalOrdersPolicy",
  ],
  covers: {
    rules: [],
    decisions: [],
    states: [],
    transitions: [],
    invariants: [],
  },
  given: {
    businessSituation: "The RS strategy is enabled for ZROUSDT. Its pair configuration is loaded before any market price is received.",
    configuration: {
      strategy: "Recovery Seller (RS)",
      symbol: "ZROUSDT",
      tradingEnvironment: "BOTH (isolated HSR simulation only)",
      investment: 10,
      orderQuantity: 5,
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
        priceIncrement: "0.001",
        quantityIncrement: "0.01",
        minQuantity: "0.01",
        minNotional: "5",
        pricePrecision: 3,
        quantityPrecision: 2,
      },
    },
    initialState: {
      balances: {
        USDT: {
          free: "1000",
          locked: "0",
        },
        ZRO: {
          free: "0",
          locked: "0",
        },
      },
      positions: [],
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
