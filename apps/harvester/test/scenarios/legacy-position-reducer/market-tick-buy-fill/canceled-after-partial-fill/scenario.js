import { defineScenario } from "../../../shared/define-scenario.js"
import { legacyPositionReducerGraphBuyPartiallyFilledScenario as firstPartialScenario } from "../initial-buy-partially-filled/scenario.js"

export const legacyPositionReducerGraphBuyLifecycle007Scenario = defineScenario({
  id: "RS-RUNTIME-GRAPH-007",
  family: "LPR-RUNTIME",
  name: "LPR BUY is canceled after a partial fill",
  priority: "P0",
  authority: ["apps/harvester/docs/strategies/lpr/legacy-position-reducer-domain-specification.md"],
  layer: "APPLICATION",
  configFields: [],
  covers: {
      rules: [
        "RS_BUY_CONFIRMED_FILL_ONLY",
        "RS_CANONICAL_FILL_EXACT_ONCE",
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
    ...firstPartialScenario.given,
    businessSituation: "The initial 100 ARB Legacy Position Reducer BUY has received 40 ARB; the exchange then cancels the remaining open quantity.",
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
        "type": "BUY_CANCELED",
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
    buyOrderStatus: "CANCELED",
    buyExecutedQuantity: "40",
    recoveryBuyOrderStatus: "CANCELED",
    recoveryBuyExecutedQuantity: "40",
    sellOrderSubmitted: true,
    sellOrderStatus: "OPEN",
    orders:
      [
        {
          "side": "BUY",
          "price": "0.997",
          "quantity": "100",
          "executedQuantity": "40",
          "status": "CANCELED",
          "type": "LIMIT_MAKER",
          "strategyId": "legacy-position-reducer"
        },
        {
          "side": "SELL",
          "price": "1",
          "quantity": "41",
          "executedQuantity": "0",
          "status": "OPEN",
          "type": "LIMIT_MAKER",
          "strategyId": "legacy-position-reducer"
        }
      ],
    positionQuantities: ["40"],
    positionSpentAmounts: ["39.88"],
    brokerFillCount: 1,
    portfolioAppliedFillCount: 1,
  },
  mustNot: [
    "count an unfilled BUY remainder as acquired inventory",
    "change the accepted broker order identity during subsequent fills or terminal reconciliation",
    "discard confirmed BUY fills when the remaining order is canceled or expires",
    "cancel the still-open BUY to create SELL coverage",
    "create more than one active recovery SELL for the Position",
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
  ],
  test: {
    file: "apps/harvester/test/scenarios/legacy-position-reducer/market-tick-buy-fill/canceled-after-partial-fill/execution.test.js",
    title: "LPR-RUNTIME-GRAPH-007 proves LPR BUY is canceled after a partial fill through the production Harvester runtime",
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
          "label": "40 ARB fill applied; the BUY later terminates; one 41 ARB SELL (40 recovery + 1 legacy) remains active"
        },
        {
          "id": "buy-canceled-after-partial-fill",
          "kind": "TERMINAL",
          "label": "LPR BUY is canceled after a partial fill"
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
          "id": "report-buy-canceled-2",
          "from": "buy-partially-filled",
          "to": "buy-canceled-after-partial-fill",
          "eventType": "BUY_CANCELED"
        }
      ],
  },
})

// Compatibility export for historical scenario references; the canonical strategy is LPR.
export const recoverySellerGraphBuyLifecycle007Scenario = legacyPositionReducerGraphBuyLifecycle007Scenario
