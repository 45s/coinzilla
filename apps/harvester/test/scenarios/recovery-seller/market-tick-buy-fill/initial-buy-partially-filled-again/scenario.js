import { defineScenario } from "../../../shared/define-scenario.js"

export const recoverySellerGraphBuyPartiallyFilledAgainScenario = defineScenario({
  id: "RS-RUNTIME-GRAPH-005",
  family: "RS-RUNTIME",
  name: "RS BUY receives a second partial fill",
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
    businessSituation: "The configured ARBUSDT Recovery Seller BUY has already received a 40 ARB partial fill; the same open order receives another partial execution.",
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
      type: "BUY_PARTIAL_FILL",
      strategyId: "RS_recoverySeller",
      quantity: "40",
      price: "0.997",
    },
    {
      type: "BUY_PARTIAL_FILL",
      strategyId: "RS_recoverySeller",
      quantity: "40",
      price: "0.997",
    },
  ],

  inputSchema: {
    type: "object",
    properties: {},
    required: [],
    additionalProperties: false,
  },

  then: {
    decision: {
      strategyId: "RS_recoverySeller",
      action: "BUY",
    },
    buyOrderSubmitted: true,
    buyOrderStatus: "PARTIALLY_FILLED",
    buyExecutedQuantity: "80",
    sellOrderSubmitted: false,
    sellOrderStatus: "NOT_SUBMITTED",
    orders: [
      {
        side: "BUY",
        price: "0.997",
        quantity: "100",
        executedQuantity: "80",
        status: "PARTIALLY_FILLED",
        type: "LIMIT",
        strategyId: "RS_recoverySeller",
      },
    ],
    positionQuantities: ["80"],
    positionSpentAmounts: ["79.76"],
    brokerFillCount: 2,
    portfolioAppliedFillCount: 2,
  },

  mustNot: [
    "treat the unfilled 20 ARB as acquired inventory",
    "replace or duplicate the original 100 ARB BUY order",
    "submit a recovery SELL while the BUY remains partially filled",
    "apply either canonical BUY fill to the production Portfolio more than once",
    "read or import the live recoverySellerPairs configuration",
    "treat legacyPosition as exchange free balance or confirmed custody",
    "connect to a real exchange or submit a real exchange order",
  ],
  subcases: [],
  implementation: [
    "apps/harvester/src/bootstrap/start-harvester.js",
  ],
  test: {
    file: "apps/harvester/test/scenarios/recovery-seller/market-tick-buy-fill/initial-buy-partially-filled-again/execution.test.js",
    title: "RS-RUNTIME-GRAPH-005 proves a second partial BUY fill accumulates on the same production order",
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
    maxTransitions: 3,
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
        id: "first-partial-fill",
        kind: "CHECKPOINT",
        label: "First 40 ARB applied; 60 ARB remains",
      },
      {
        id: "second-partial-fill",
        kind: "TERMINAL",
        label: "80 ARB applied; 20 ARB remains on the open BUY",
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
        id: "report-first-partial-buy-fill",
        from: "buy-order-submitted",
        to: "first-partial-fill",
        eventType: "BUY_PARTIAL_FILL",
      },
      {
        id: "report-second-partial-buy-fill",
        from: "first-partial-fill",
        to: "second-partial-fill",
        eventType: "BUY_PARTIAL_FILL",
      },
    ],
  },
})
