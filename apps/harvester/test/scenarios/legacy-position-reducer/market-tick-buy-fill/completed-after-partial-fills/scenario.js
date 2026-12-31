import { defineScenario } from "../../../shared/define-scenario.js"
import { legacyPositionReducerGraphBuyPartiallyFilledScenario as firstPartialScenario } from "../initial-buy-partially-filled/scenario.js"

export const legacyPositionReducerGraphBuyLifecycle006Scenario = defineScenario({
  id: "RS-RUNTIME-GRAPH-006",
  family: "LPR-RUNTIME",
  name: "LPR BUY completes after multiple partial fills with a recalculated single recovery SELL",
  priority: "P0",
  authority: ["apps/harvester/docs/strategies/lpr/legacy-position-reducer-domain-specification.md"],
  layer: "APPLICATION",
  configFields: [],
  covers: {
      rules: [
        "RS_BUY_CONFIRMED_FILL_ONLY",
        "RS_BUY_ACTUAL_QUOTE_COST",
        "RS_CANONICAL_FILL_EXACT_ONCE",
        "RS_MIXED_ALLOCATION_CONSERVATION",
        "RS_DUAL_PROJECTION_ATOMICITY",
        "RS_SELL_ONE_LIFECYCLE_PER_CYCLE",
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
        "RS_DUAL_PROJECTION_ATOMICITY",
        "RS_ONE_SELL_PER_CYCLE",
        "RS_RESERVATION_CONSERVATION",
        "RS_RECONCILIATION_CONTINUES",
      ],
    },
  given: {
    ...firstPartialScenario.given,
    businessSituation: "The initial 100 ARB Legacy Position Reducer BUY has received 40 ARB and then 30 ARB; the exchange now confirms the remaining 30 ARB.",
  },
  when:
    [
      {
        "type": "MARKET_TICK",
        "symbol": "ARBUSDT",
        "price": "1"
      },
      {
        "type": "BUY_PARTIAL_FILL",
        "strategyId": "legacy-position-reducer",
        "quantity": "40",
        "price": "0.997"
      },
      {
        "type": "BUY_PARTIAL_FILL",
        "strategyId": "legacy-position-reducer",
        "quantity": "30",
        "price": "0.997"
      },
      {
        "type": "BUY_FILL",
        "strategyId": "legacy-position-reducer"
      }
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
    recoveryBuyOrderStatus: "FILLED",
    recoveryBuyExecutedQuantity: "100",
    sellOrderSubmitted: true,
    sellOrderStatus: "OPEN",
    orders:
      [
        {
          "side": "BUY",
          "price": "0.997",
          "quantity": "100",
          "executedQuantity": "100",
          "status": "FILLED",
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
          "quantity": "71",
          "executedQuantity": "0",
          "status": "CANCELED",
          "type": "LIMIT_MAKER",
          "strategyId": "legacy-position-reducer"
        },
        {
          "side": "SELL",
          "price": "1",
          "quantity": "101",
          "executedQuantity": "0",
          "status": "OPEN",
          "type": "LIMIT_MAKER",
          "strategyId": "legacy-position-reducer"
        }
      ],
    positionQuantities: ["100"],
    positionSpentAmounts: ["99.7"],
    brokerFillCount: 3,
    portfolioAppliedFillCount: 3,
  },
  mustNot: [
    "count an unfilled BUY remainder as acquired inventory",
    "change the accepted broker order identity during subsequent fills or terminal reconciliation",
    "discard confirmed BUY fills when the remaining order is canceled or expires",
    "submit a recovery SELL from a nonterminal partial BUY or solely because the remaining BUY was canceled or expired",
    "apply any canonical BUY fill to the production Portfolio more than once",
    "read or import the operator's live legacyPositionReducerPairs configuration",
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
    file: "apps/harvester/test/scenarios/legacy-position-reducer/market-tick-buy-fill/completed-after-partial-fills/execution.test.js",
    title: "LPR-RUNTIME-GRAPH-006 proves the completed BUY leaves exactly one recalculated recovery SELL through the production Harvester runtime",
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
    maxTransitions: 4,
    nodes:
      [
        {
          "id": "configured",
          "kind": "STATE",
          "label": "RS configured"
        },
        {
          "id": "buy-order-submitted",
          "kind": "CHECKPOINT",
          "label": "Production LPR BUY submitted"
        },
        {
          "id": "buy-partially-filled",
          "kind": "CHECKPOINT",
          "label": "40 ARB fill applied; 60 ARB remains open"
        },
        {
          "id": "event-3",
          "kind": "CHECKPOINT",
          "label": "Second partial BUY fill applied"
        },
        {
          "id": "buy-fully-filled-after-partials",
          "kind": "TERMINAL",
          "label": "LPR BUY completes after multiple partial fills"
        }
      ],
    transitions:
      [
        {
          "id": "submit-initial-buy",
          "from": "configured",
          "to": "buy-order-submitted",
          "eventType": "MARKET_TICK"
        },
        {
          "id": "report-first-partial-fill",
          "from": "buy-order-submitted",
          "to": "buy-partially-filled",
          "eventType": "BUY_PARTIAL_FILL"
        },
        {
          "id": "report-buy-partial-fill-2",
          "from": "buy-partially-filled",
          "to": "event-3",
          "eventType": "BUY_PARTIAL_FILL"
        },
        {
          "id": "report-buy-fill-3",
          "from": "event-3",
          "to": "buy-fully-filled-after-partials",
          "eventType": "BUY_FILL"
        }
      ],
  },
})

// Compatibility export for historical scenario references; the canonical strategy is LPR.
export const recoverySellerGraphBuyLifecycle006Scenario = legacyPositionReducerGraphBuyLifecycle006Scenario
