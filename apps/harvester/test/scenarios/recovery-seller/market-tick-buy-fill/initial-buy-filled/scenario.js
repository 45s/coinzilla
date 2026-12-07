import { defineScenario } from "../../../shared/define-scenario.js"

export const recoverySellerGraphBuyFilledScenario = defineScenario({
  id: "RS-RUNTIME-GRAPH-002",
  family: "RS-RUNTIME",
  name: "RS BUY fully filled",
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
    businessSituation: "The configured ARBUSDT Recovery Seller market is ready; the graph will submit its initial BUY before the exchange reports a full fill.",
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
    {
      type: "BUY_FILL",
      strategyId: "RS_recoverySeller",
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
    buyOrderSubmitted: true,
    buyOrderStatus: "FILLED",
    buyExecutedQuantity: "100",
    sellOrderSubmitted: false,
    orders: [
      {
        side: "BUY",
        price: "0.997",
        quantity: "100",
        executedQuantity: "100",
        status: "FILLED",
        type: "LIMIT",
        strategyId: "RS_recoverySeller",
      },
    ],
    positionQuantities: ["100"],
    positionSpentAmounts: ["99.7"],
    brokerFillCount: 1,
    portfolioAppliedFillCount: 1,
  },

  mustNot: [
    "treat a submitted order acknowledgement as proof of a fill",
    "mark the BUY filled without processing the exchange execution report through the production user-data handler",
    "apply the same fill to the production Portfolio more than once",
    "submit a recovery SELL before a subsequent eligible market evaluation",
    "read or import the live recoverySellerPairs configuration",
    "treat legacyPosition as exchange free balance or confirmed custody",
    "connect to a real exchange or submit a real exchange order",
  ],
  subcases: [],
  implementation: [
    "apps/harvester/src/bootstrap/start-harvester.js",
  ],
  test: {
    file: "apps/harvester/test/scenarios/recovery-seller/market-tick-buy-fill/initial-buy-filled/execution.test.js",
    title: "RS-RUNTIME-GRAPH-002 proves a full BUY fill is processed and applied by the production Harvester runtime",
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
    maxTransitions: 2,
    nodes: [
      {
        id: "configured",
        kind: "STATE",
        label: "RS configured",
      },
      {
        id: "buy-order-submitted",
        kind: "CHECKPOINT",
        label: "Production RS BUY submitted",
      },
      {
        id: "buy-filled",
        kind: "TERMINAL",
        label: "Full BUY fill applied to production Portfolio",
      },
    ],
    transitions: [
      {
        id: "submit-initial-buy",
        from: "configured",
        to: "buy-order-submitted",
        eventType: "MARKET_TICK",
      },
      {
        id: "report-full-buy-fill",
        from: "buy-order-submitted",
        to: "buy-filled",
        eventType: "BUY_FILL",
      },
    ],
  },
})
