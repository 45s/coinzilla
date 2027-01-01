import { defineScenario } from "../../../shared/define-scenario.js"

export const legacyPositionReducerGraphBuyPartiallyFilledScenario = defineScenario({
  id: "RS-RUNTIME-GRAPH-004",
  family: "LPR-RUNTIME",
  name: "LPR BUY partially filled",
  priority: "P0",
  authority: ["apps/harvester/docs/strategies/lpr/legacy-position-reducer-domain-specification.md"],
  layer: "APPLICATION",
  configFields: [],
  covers: {
      rules: [
        "RS_BUY_CONFIRMED_FILL_ONLY",
        "RS_BUY_NET_BASE_AFTER_FEES",
        "RS_BUY_ACTIVE_ORDER_GATE",
        "RS_SELL_ONE_LIFECYCLE_PER_CYCLE",
        "RS_SELL_VERIFIED_UNRESERVED_QUANTITY",
        "RS_PROFIT_RECOVERY_MINIMUM",
        "RS_PROFIT_LEGACY_NON_NEGATIVE",
        "RS_PROFIT_COMBINED_MINIMUM",
      ],
      decisions: [
        "RS_BUY_ELIGIBILITY",
        "RS_ORDER_LIFECYCLE",
        "RS_SELL_ELIGIBILITY",
        "RS_SELL_PLAN",
      ],
      states: [
        "ACCUMULATING",
        "SELL_SUBMITTED",
      ],
      transitions: [
        "RS_ACCUMULATING_TO_SELL_SUBMITTED",
      ],
      invariants: [
        "RS_STABLE_OWNERSHIP",
        "RS_CUSTODY_CONSERVATION",
        "RS_QUANTITY_CONSERVATION",
        "RS_ONE_SELL_PER_CYCLE",
        "RS_RESERVATION_CONSERVATION",
      ],
    },

  given: {
    accountBalances: {
      baseFree: "1",
    },
    businessSituation: "The configured ARBUSDT Legacy Position Reducer market has submitted its initial BUY; the exchange confirms only part of that order has executed.",
    configuration: {
      strategy: "legacy-position-reducer",
      enabled: true,
      pairs: {
        ARBUSDT: {
          enabled: true,
          tradingEnvironment: "testnet",
          enableVolatilityProtection: false,
          minProfit: 0.01,
          fees: {
            makerRate: "0",
            takerRate: "0",
          },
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
      type: "BUY_PARTIAL_FILL",
      strategyId: "legacy-position-reducer",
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
      strategyId: "legacy-position-reducer",
      action: "BUY",
    },
    buyOrderSubmitted: true,
    buyOrderStatus: "PARTIALLY_FILLED",
    buyExecutedQuantity: "40",
    sellOrderSubmitted: true,
    sellOrderStatus: "OPEN",
    positionQuantities: ["40"],
    positionSpentAmounts: ["39.88"],
    brokerFillCount: 1,
    portfolioAppliedFillCount: 1,
  },

  mustNot: [
    "treat the unfilled 60 ARB as acquired inventory",
    "mark the BUY FILLED while its remaining quantity is still open",
    "cancel or replace the still-open BUY to enable SELL coverage",
    "create more than one active recovery SELL for the Position",
    "apply the same canonical BUY fill to the production Portfolio more than once",
    "read or import the live legacyPositionReducerPairs configuration",
    "treat legacyPosition as exchange free balance or confirmed custody",
    "connect to a real exchange or submit a real exchange order",
  ],
  subcases: [],
  implementation: [
    "apps/harvester/src/bootstrap/start-harvester.js",
    "apps/harvester/src/use-cases/create-user-data-event-transition.js",
    "apps/harvester/src/strategies/legacy-position-reducer/use-cases/create-order-event-workflow.js",
    "apps/harvester/src/strategies/legacy-position-reducer/use-cases/create-unknown-sell-reconciliation-workflow.js",
    "apps/harvester/src/strategies/legacy-position-reducer/use-cases/create-sell-repricing-workflow.js",
    "apps/harvester/src/strategies/legacy-position-reducer/use-cases/create-order-submitter.js",
    "apps/harvester/src/strategies/legacy-position-reducer/use-cases/create-accounting-workflow.js",
  ],
  test: {
    file: "apps/harvester/test/scenarios/legacy-position-reducer/market-tick-buy-fill/initial-buy-partially-filled/execution.test.js",
    title: "LPR-RUNTIME-GRAPH-004 proves a partial BUY fill updates only confirmed production inventory and leaves the BUY open",
  },
  status: "PARTIAL",
  evidence: null,
  executionStatus: "EXECUTABLE",
  executable: true,
  execution: {
    executorId: "recovery-seller.production-harvester-runtime",
  },

  nextScenarioIds: [
    "RS-RUNTIME-GRAPH-005",
    "RS-RUNTIME-GRAPH-007",
    "RS-RUNTIME-GRAPH-008",
    "RS-RUNTIME-GRAPH-009",
  ],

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
        id: "buy-partially-filled",
        kind: "TERMINAL",
        label: "40 ARB applied; BUY remains open; one 41 ARB SELL (40 recovery + 1 legacy) is active",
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
        id: "report-partial-buy-fill",
        from: "buy-order-submitted",
        to: "buy-partially-filled",
        eventType: "BUY_PARTIAL_FILL",
      },
    ],
  },
})

// Compatibility export for historical scenario references; the canonical strategy is LPR.
export const recoverySellerGraphBuyPartiallyFilledScenario = legacyPositionReducerGraphBuyPartiallyFilledScenario
