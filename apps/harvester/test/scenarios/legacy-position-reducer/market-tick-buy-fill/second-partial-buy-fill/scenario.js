import { defineScenario } from "../../../shared/define-scenario.js"

export const legacyPositionReducerGraphBuyPartiallyFilledAgainScenario = defineScenario({
  id: "RS-RUNTIME-GRAPH-009",
  family: "LPR-RUNTIME",
  name: "LPR BUY second partial fill recalculates the single recovery SELL",
  priority: "P0",
  authority: ["apps/harvester/docs/strategies/lpr/legacy-position-reducer-domain-specification.md"],
  layer: "APPLICATION",
  configFields: [],
  covers: {
      rules: [
        "RS_BUY_CONFIRMED_FILL_ONLY",
        "RS_CANONICAL_FILL_EXACT_ONCE",
        "RS_BUY_ACTIVE_ORDER_GATE",
        "RS_SELL_ONE_LIFECYCLE_PER_CYCLE",
        "RS_ACCOUNT_BASE_RESERVATION",
        "RS_RECONCILIATION_CONTINUES",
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
        "RECONCILIATION_REQUIRED",
      ],
      transitions: [
        "RS_ACCUMULATING_TO_SELL_SUBMITTED",
        "RS_SELL_SUBMITTED_TO_RECONCILIATION_REQUIRED",
      ],
      invariants: [
        "RS_STABLE_OWNERSHIP",
        "RS_EXACT_ONCE",
        "RS_ONE_SELL_PER_CYCLE",
        "RS_RESERVATION_CONSERVATION",
        "RS_RECONCILIATION_CONTINUES",
      ],
    },

  given: {
    accountBalances: { baseFree: "1" },
    businessSituation: "The configured ARBUSDT Legacy Position Reducer BUY has already received a 40 ARB partial fill; the same open order receives another partial execution.",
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
    buyExecutedQuantity: "80",
    sellOrderSubmitted: true,
    sellOrderStatus: "OPEN",
    orders: [
      {
        "side": "BUY",
        "price": "0.997",
        "quantity": "100",
        "executedQuantity": "80",
        "status": "PARTIALLY_FILLED",
        "type": "LIMIT_MAKER",
        "strategyId": "legacy-position-reducer"
      },
      {
        "side": "SELL",
        "price": "1",
        "quantity": "41",
        "executedQuantity": "0",
        "status": "CANCELED",
        "type": "LIMIT_MAKER",
        "strategyId": "legacy-position-reducer"
      },
      {
        "side": "SELL",
        "price": "1",
        "quantity": "81",
        "executedQuantity": "0",
        "status": "OPEN",
        "type": "LIMIT_MAKER",
        "strategyId": "legacy-position-reducer"
      }
    ],
    positionQuantities: ["80"],
    positionSpentAmounts: ["79.76"],
    brokerFillCount: 2,
    portfolioAppliedFillCount: 2,
  },

  mustNot: [
    "treat the unfilled 20 ARB as acquired inventory",
    "replace or duplicate the original 100 ARB BUY order",
    "cancel the still-open BUY to enable SELL recalculation",
    "have more than one active recovery SELL for the Position",
    "apply either canonical BUY fill to the production Portfolio more than once",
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
    "apps/harvester/src/shared/application/create-recovery-sell-cancellation-workflow.js",
    "apps/harvester/src/strategies/coin-grabber/conservative/use-cases/create-owned-order-management.js",
  ],
  test: {
    file: "apps/harvester/test/scenarios/legacy-position-reducer/market-tick-buy-fill/second-partial-buy-fill/execution.test.js",
    title: "LPR-RUNTIME-GRAPH-009 proves a second partial BUY fill recalculates one active recovery SELL",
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
        label: "Production LPR BUY submitted",
      },
      {
        id: "first-partial-fill",
        kind: "CHECKPOINT",
        label: "First 40 ARB applied; 60 ARB remains",
      },
      {
        id: "second-partial-fill",
        kind: "TERMINAL",
        label: "80 ARB applied; BUY remains open; one 81 ARB SELL (80 recovery + 1 legacy) is active",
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

// Compatibility export for historical scenario references; the canonical strategy is LPR.
export const recoverySellerGraphBuyPartiallyFilledAgainScenario = legacyPositionReducerGraphBuyPartiallyFilledAgainScenario
