import { defineScenario } from "../../../shared/define-scenario.js"

export const legacyPositionReducerGraphBuyFilledScenario = defineScenario({
  id: "RS-RUNTIME-GRAPH-003",
  family: "LPR-RUNTIME",
  name: "A confirmed LPR BUY fill submits one profitable SELL when market meets the combined-cycle floor",
  priority: "P0",
  authority: ["apps/harvester/docs/strategies/lpr/legacy-position-reducer-domain-specification.md"],
  layer: "APPLICATION",
  configFields: [],
  covers: {
      rules: [
        "RS_BUY_CONFIRMED_FILL_ONLY",
        "RS_BUY_ACTUAL_QUOTE_COST",
        "RS_SELL_ONE_LIFECYCLE_PER_CYCLE",
        "RS_PROFIT_RECOVERY_MINIMUM",
        "RS_PROFIT_LEGACY_COST_INCLUDED_IN_COMBINED",
        "RS_LEGACY_ALLOCATION_PNL_REPORTED",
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
        "RS_RECOVERY_MINIMUM_CANNOT_BE_SUBSIDIZED",
        "RS_LEGACY_HISTORICAL_COST_INCLUDED_IN_COMBINED",
      ],
    },

  given: {
    accountBalances: { baseFree: "1" },
    businessSituation: "The production Harvester submits an ARBUSDT BUY from a 0.5 market at its 0.4985 limit. The confirmed BUY fill costs 49.85 USDT; the 1 ARB legacy slice adds 0.5775 USDT historical cost. The combined-cycle minimum rounds below the current 0.5 market, so the BUY-fill event immediately submits one 101 ARB SELL at 0.5. The legacy allocation loss remains visible while the complete cycle is profitable.",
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
      price: "0.5",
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
    sellOrderPrice: "0.5",
    sellOrderQuantity: "101",
    sellOrderStrategyId: "legacy-position-reducer",
    brokerSubmissionCallCount: 2,
    sellSubmissionCallCount: 1,
    positionQuantities: ["100"],
    positionSpentAmounts: ["49.85"],
    brokerFillCount: 1,
    portfolioAppliedFillCount: 1,
  },

  mustNot: [
    "treat a submitted order acknowledgement as proof of a fill",
    "mark the BUY filled without processing the exchange execution report through the production user-data handler",
    "apply the same fill to the production Portfolio more than once",
    "submit a recovery SELL before the BUY fill is confirmed or before recovery, combined-cycle profitability and broker-filter gates pass",
    "wait for a later market tick to submit the SELL after the confirmed BUY-fill event",
    "report a SELL intent as a broker submission without an actual offline broker placeOrder call",
    "read or import the live legacyPositionReducerPairs configuration",
    "treat legacyPosition as exchange free balance or confirmed custody",
    "connect to a real exchange or submit a real exchange order",
  ],
  subcases: [
    {
      id: "RS-RUNTIME-GRAPH-003-A",
      description: "A confirmed full BUY fill immediately causes exactly one broker-facing LPR SELL submission when market price already meets the recovery and combined-cycle floor through production startHarvester composition.",
      status: "TEST-MAPPED",
      test: {
        file: "apps/harvester/test/scenarios/legacy-position-reducer/market-tick-buy-fill/initial-buy-filled/execution.test.js",
        title: "LPR-RUNTIME-GRAPH-003 proves the production BUY-fill event submits exactly one profitable SELL at the combined-cycle floor",
      },
      evidence: null,
    },
  ],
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
    file: "apps/harvester/test/scenarios/legacy-position-reducer/market-tick-buy-fill/initial-buy-filled/execution.test.js",
    title: "LPR-RUNTIME-GRAPH-003 proves the production BUY-fill event submits exactly one profitable resting SELL below target",
  },
  status: "TEST-MAPPED",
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
        label: "LPR configured",
      },
      {
        id: "buy-order-submitted",
        kind: "CHECKPOINT",
        label: "Production LPR BUY submitted",
      },
      {
        id: "buy-filled",
        kind: "TERMINAL",
        label: "Market meets the combined-cycle floor; BUY fill applied and profitable SELL submitted",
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
        id: "report-full-buy-fill-and-submit-sell",
        from: "buy-order-submitted",
        to: "buy-filled",
        eventType: "BUY_FILL",
      },
    ],
  },
})

// Compatibility export for historical scenario references; the canonical strategy is LPR.
export const recoverySellerGraphBuyFilledScenario = legacyPositionReducerGraphBuyFilledScenario
