import { defineScenario } from "../../../shared/define-scenario.js"
import { recoverySellerGraphBuyPartiallyFilledScenario as firstPartialScenario } from "../initial-buy-partially-filled/scenario.js"

export const recoverySellerGraphBuyLifecycle005Scenario = defineScenario({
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
    ...firstPartialScenario.given,
    businessSituation: "The initial 100 ARB Recovery Seller BUY has already received 40 ARB; the exchange now confirms another 30 ARB on the same open order.",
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
        "strategyId": "RS_recoverySeller",
        "quantity": "40",
        "price": "0.997"
      },
      {
        "type": "BUY_PARTIAL_FILL",
        "strategyId": "RS_recoverySeller",
        "quantity": "30",
        "price": "0.997"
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
      strategyId: "RS_recoverySeller",
      action: "BUY",
    },
    buyOrderSubmitted: true,
    buyOrderStatus: "PARTIALLY_FILLED",
    buyExecutedQuantity: "70",
    recoveryBuyOrderStatus: "PARTIALLY_FILLED",
    recoveryBuyExecutedQuantity: "70",
    sellOrderSubmitted: false,
    sellOrderStatus: "NOT_SUBMITTED",
    orders:
      [
        {
          "side": "BUY",
          "price": "0.997",
          "quantity": "100",
          "executedQuantity": "70",
          "status": "PARTIALLY_FILLED",
          "type": "LIMIT",
          "strategyId": "RS_recoverySeller"
        }
      ],
    positionQuantities: ["70"],
    positionSpentAmounts: ["69.79"],
    brokerFillCount: 2,
    portfolioAppliedFillCount: 2,
  },
  mustNot: [
    "count an unfilled BUY remainder as acquired inventory",
    "change the accepted broker order identity during subsequent fills or terminal reconciliation",
    "discard confirmed BUY fills when the remaining order is canceled or expires",
    "submit a recovery SELL from a nonterminal partial BUY or solely because the remaining BUY was canceled or expired",
    "apply any canonical BUY fill to the production Portfolio more than once",
    "read or import the operator's live recoverySellerPairs configuration",
    "treat legacyPosition as exchange free balance or confirmed custody",
    "connect to a real exchange or submit a real exchange order",
  ],
  subcases: [],
  implementation: [
    "apps/harvester/src/bootstrap/start-harvester.js",
  ],
  test: {
    file: "apps/harvester/test/scenarios/recovery-seller/market-tick-buy-fill/second-partial-fill/execution.test.js",
    title: "RS-RUNTIME-GRAPH-005 proves rs buy receives a second partial fill through the production Harvester runtime",
  },
  status: "PARTIAL",
  evidence: null,
  executionStatus: "EXECUTABLE",
  executable: true,
  execution: {
    executorId: "recovery-seller.production-harvester-runtime",
  },
  nextScenarioIds: ["RS-RUNTIME-GRAPH-006"],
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
          "label": "Production RS BUY submitted"
        },
        {
          "id": "buy-partially-filled",
          "kind": "CHECKPOINT",
          "label": "40 ARB fill applied; 60 ARB remains open"
        },
        {
          "id": "buy-partially-filled-again",
          "kind": "TERMINAL",
          "label": "RS BUY receives a second partial fill"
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
          "to": "buy-partially-filled-again",
          "eventType": "BUY_PARTIAL_FILL"
        }
      ],
  },
})
