import { defineScenario } from "../../../shared/define-scenario.js"

export const recoverySellerGraphMarketTickScenario = defineScenario({
  id: "RS-RUNTIME-GRAPH-001",
  family: "RS-RUNTIME",
  name: "RS initial BUY",
  priority: "P0",
  authority: ["apps/harvester/docs/domain/recovery-seller-domain-specification.md"],
  layer: "APPLICATION",
  configFields: [],
  covers: {
    rules: [],
    decisions: [],
    states: [],
    transitions: [],
    invariants: [],
  },

  given: {
    businessSituation: "The configured ARBUSDT Recovery Seller market is loaded; no market event or order exists yet.",
    configuration: {
      strategy: "RS_recoverySeller",
      enabled: true,
      pairs: {
        ARBUSDT: {
          enabled: true,
          tradingEnvironment: "testnet",
          enableVolatilityProtection: false,
          minProfit: 0.01,
          makerPercent: 0.1,
          takerPercent: 0.1,
          legacyPosition: {
            invested: 231,
            quantity: 400,
          },
          sellQuantity: 1,
          investment: 100,
          orderQuantity: 100,
          priceStepPercent: 0.3,
        },
      },
    },
  },

  when: [
    {
      type: "MARKET_TICK",
      symbol: "ARBUSDT",
      price: "1",
    },
  ],

  inputSchema: {
    type: "object",
    properties: {},
    required: [],
    additionalProperties: false,
  },
  defaultInput: {},

  then: {
    decision: {
      strategyId: "RS_recoverySeller",
      action: "BUY",
    },
    orders: [
      {
        side: "BUY",
        type: "LIMIT_MAKER",
        price: "0.997",
        quantity: "100",
        executedQuantity: "0",
        status: "OPEN",
        strategyId: "RS_recoverySeller",
      },
    ],
    positions: [],
    brokerFillIds: [],
    portfolioAppliedFillIds: [],
  },

  mustNot: [
    "read or import the live recoverySellerPairs configuration",
    "treat legacyPosition as exchange free balance or confirmed custody",
    "submit a SELL or any additional order before a BUY fill",
    "connect to a real exchange or submit a real exchange order",
  ],
  subcases: [],
  implementation: [
    "apps/harvester/src/domain/strategies/recovery-seller/evaluate-buy-decision.js",
  ],
  test: {
    file: "apps/harvester/test/scenarios/recovery-seller/market-tick/buy-submission/execution.test.js",
    title: "RS-RUNTIME-GRAPH-001 proves the production initial BUY decision and resulting state",
  },
  status: "PARTIAL",
  evidence: null,
  executionStatus: "EXECUTABLE",
  executable: true,
  execution: {
    executorId: "recovery-seller.production-harvester-runtime",
  },

  graph: {
    startNodeId: "configured",
    maxTransitions: 1,
    nodes: [
      {
        id: "configured",
        kind: "STATE",
        label: "RS configured",
      },
      {
        id: "buy-order-submitted",
        kind: "TERMINAL",
        label: "Production RS BUY submitted",
      },
    ],
    transitions: [
      {
        id: "first-market-tick",
        from: "configured",
        to: "buy-order-submitted",
        eventType: "MARKET_TICK",
      },
    ],
  },
})
