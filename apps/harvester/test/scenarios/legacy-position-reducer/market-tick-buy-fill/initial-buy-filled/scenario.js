import { defineScenario } from "../../../shared/define-scenario.js"

export const recoverySellerGraphBuyFilledScenario = defineScenario({
  id: "RS-RUNTIME-GRAPH-003",
  family: "RS-RUNTIME",
  name: "RS BUY fully filled",
  priority: "P0",
  authority: ["apps/harvester/docs/domain/recovery-seller-domain-specification.md"],
  layer: "APPLICATION",
  configFields: [],
  covers: {
      rules: [
        "RS_BUY_CONFIRMED_FILL_ONLY",
        "RS_BUY_ACTUAL_QUOTE_COST",
        "RS_SELL_ONE_LIFECYCLE_PER_CYCLE",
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
        "RS_FINANCIAL_CONSERVATION",
        "RS_ONE_SELL_PER_CYCLE",
        "RS_RESERVATION_CONSERVATION",
      ],
    },

  given: {
    accountBalances: { baseFree: "1" },
    businessSituation: "The configured ARBUSDT Legacy Position Reducer market is ready; the graph will submit its initial BUY before the exchange reports a full fill.",
    configuration: {
      strategy: "legacy-position-reducer",
      enabled: true,
      pairs: {
        ARBUSDT: {
          enabled: true,
          tradingEnvironment: "testnet",
          enableVolatilityProtection: false,
          minProfit: 0.01,
          makerPercent: 0,
          takerPercent: 0,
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
      strategyId: "legacy-position-reducer",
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
    buyOrderStatus: "FILLED",
    buyExecutedQuantity: "100",
    sellOrderSubmitted: true,
    sellOrderStatus: "OPEN",
    positionQuantities: ["100"],
    positionSpentAmounts: ["99.7"],
    brokerFillCount: 1,
    portfolioAppliedFillCount: 1,
  },

  mustNot: [
    "treat a submitted order acknowledgement as proof of a fill",
    "mark the BUY filled without processing the exchange execution report through the production user-data handler",
    "apply the same fill to the production Portfolio more than once",
    "submit a recovery SELL before the BUY fill is confirmed or before independent profitability and broker-filter gates pass",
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
    file: "apps/harvester/test/scenarios/recovery-seller/market-tick-buy-fill/initial-buy-filled/execution.test.js",
    title: "RS-RUNTIME-GRAPH-003 proves a full BUY fill is processed and applied by the production Harvester runtime",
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
