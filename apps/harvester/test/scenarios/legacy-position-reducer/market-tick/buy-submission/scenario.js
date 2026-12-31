import { defineScenario } from "../../../shared/define-scenario.js"

export const legacyPositionReducerGraphMarketTickScenario = defineScenario({
  id: "RS-RUNTIME-GRAPH-001",
  family: "LPR-RUNTIME",
  name: "LPR initial BUY",
  nextScenarioId: "RS-RUNTIME-GRAPH-003",
  nextScenarioIds: ["RS-RUNTIME-GRAPH-004"],
  priority: "P0",
  authority: ["apps/harvester/docs/strategies/lpr/legacy-position-reducer-domain-specification.md"],
  layer: "APPLICATION",
  configFields: [],
  covers: {
      rules: [
        "RS_BUY_INTENT_CONTRACT",
        "RS_BUY_READINESS_REQUIRED",
        "RS_BUY_ACTIVE_ORDER_GATE",
        "RS_BUY_BUDGET_LIMIT",
      ],
      decisions: [
        "RS_BUY_ELIGIBILITY",
        "RS_ORDER_LIFECYCLE",
      ],
      states: [
        "ACCUMULATING",
      ],
      transitions: [
      ],
      invariants: [
        "RS_STABLE_OWNERSHIP",
        "RS_RESERVATION_CONSERVATION",
      ],
    },

  given: {
    businessSituation: "The configured ARBUSDT LPR market is loaded; no market event or order exists yet.",
    configuration: {
      strategy: "legacy-position-reducer",
      enabled: true,
      pairs: {
        ARBUSDT: {
          enabled: true,
          tradingEnvironment: "testnet",
          enableVolatilityProtection: false,
          minProfit: 0.01,
          fees: Object.freeze({
  makerRate: "0.001",
  takerRate: "0.001",
}),
          legacyPosition: {
            invested: 231,
            quantity: 400,
          },
          sellQuantity: 1,
          investmentLimit: "100",
          orderQuantity: "100",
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
      strategyId: "legacy-position-reducer",
      action: "BUY",
    },
    orders: [
      {
        side: "BUY",
        type: "LIMIT",
        price: "0.997",
        quantity: "100",
        executedQuantity: "0",
        status: "OPEN",
        strategyId: "legacy-position-reducer",
      },
    ],
    sellOrderSubmitted: false,
    sellOrderStatus: "NOT_SUBMITTED",
    positions: [],
    brokerFillIds: [],
    portfolioAppliedFillIds: [],
  },

  mustNot: [
    "read or import the live legacyPositionReducerPairs configuration",
    "treat legacyPosition as exchange free balance or confirmed custody",
    "submit a SELL or any additional order before a BUY fill",
    "connect to a real exchange or submit a real exchange order",
  ],
  subcases: [],
  implementation: [
    "apps/harvester/src/strategies/legacy-position-reducer/domain/evaluate-buy-decision.js",
  ],
  test: {
    file: "apps/harvester/test/scenarios/legacy-position-reducer/market-tick/buy-submission/execution.test.js",
    title: "LPR-RUNTIME-GRAPH-001 proves the initial BUY and prevents a duplicate BUY on the next market tick",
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
        label: "Production LPR BUY submitted",
      },
      {
        id: "no-duplicate-buy",
        kind: "TERMINAL",
        label: "Next market tick does not duplicate the open BUY",
      },
    ],
    transitions: [
      {
        id: "first-market-tick",
        from: "configured",
        to: "buy-order-submitted",
        eventType: "MARKET_TICK",
      },
      {
        id: "next-market-tick",
        from: "buy-order-submitted",
        to: "no-duplicate-buy",
        eventType: "MARKET_TICK",
      },
    ],
  },
})

// Compatibility export for historical scenario references; the canonical strategy is LPR.
export const recoverySellerGraphMarketTickScenario = legacyPositionReducerGraphMarketTickScenario
