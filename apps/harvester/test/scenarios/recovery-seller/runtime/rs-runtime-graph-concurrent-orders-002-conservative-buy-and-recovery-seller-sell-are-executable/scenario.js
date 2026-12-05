import { defineScenario } from "../../../shared/define-scenario.js"
import {
  RUNTIME_FIXTURE,
  RUNTIME_SCENARIO_READINESS_REASONS,
} from "../../scenarios/runtime-factory.js"

const BASE_INPUT = Object.freeze({
  ...RUNTIME_FIXTURE.input,
  investment: 10,
  orderQuantity: 5,
  externalOrdersPolicy: "IGNORE",
  conservativeBuyEnabled: true,
  conservativeInvestment: 100,
  conservativeOrderQuantity: 5,
  conservativeMinProfit: 0.2,
  rejectSide: "NONE",
})
const BUY_REJECTED_INPUT = Object.freeze({
  ...BASE_INPUT,
  rejectSide: "BUY",
})
const SELL_REJECTED_INPUT = Object.freeze({
  ...BASE_INPUT,
  rejectSide: "SELL",
})

const MARKET_TICK = {
  type: "MARKET_TICK",
  price: "12.3",
}

const GRAPH = {
  startNodeId: "start",
  maxTransitions: 5,
  nodes: [
    {
      id: "start",
      kind: "STATE",
    },
    {
      id: "orders-open",
      kind: "STATE",
    },
    {
      id: "buy-partial",
      kind: "CHECKPOINT",
    },
    {
      id: "sell-partial",
      kind: "CHECKPOINT",
    },
    {
      id: "sell-partial-first",
      kind: "CHECKPOINT",
    },
    {
      id: "buy-partial-first",
      kind: "CHECKPOINT",
    },
    {
      id: "buy-filled",
      kind: "CHECKPOINT",
    },
    {
      id: "sell-filled-first",
      kind: "CHECKPOINT",
    },
    {
      id: "buy-canceled",
      kind: "CHECKPOINT",
    },
    {
      id: "sell-canceled",
      kind: "CHECKPOINT",
    },
    {
      id: "buy-expired",
      kind: "CHECKPOINT",
    },
    {
      id: "sell-expired",
      kind: "CHECKPOINT",
    },
    {
      id: "both-partial-buy-first",
      kind: "TERMINAL",
      expectedState: {
        buyOrderSubmitted: true,
        sellOrderSubmitted: true,
        buyOrderStatus: "PARTIALLY_FILLED",
        sellOrderStatus: "PARTIALLY_FILLED",
        buyExecutedQuantity: "2",
        sellExecutedQuantity: "2",
      },
    },
    {
      id: "both-partial-sell-first",
      kind: "TERMINAL",
      expectedState: {
        buyOrderSubmitted: true,
        sellOrderSubmitted: true,
        buyOrderStatus: "PARTIALLY_FILLED",
        sellOrderStatus: "PARTIALLY_FILLED",
        buyExecutedQuantity: "2",
        sellExecutedQuantity: "2",
      },
    },
    {
      id: "both-filled-buy-first",
      kind: "TERMINAL",
      expectedState: {
        buyOrderSubmitted: true,
        sellOrderSubmitted: true,
        buyOrderStatus: "FILLED",
        sellOrderStatus: "FILLED",
      },
    },
    {
      id: "both-filled-sell-first",
      kind: "TERMINAL",
      expectedState: {
        buyOrderSubmitted: true,
        sellOrderSubmitted: true,
        buyOrderStatus: "FILLED",
        sellOrderStatus: "FILLED",
      },
    },
    {
      id: "buy-rejected",
      kind: "TERMINAL",
      expectedState: {
        buyOrderSubmitted: false,
        sellOrderSubmitted: true,
        buyOrderStatus: "REJECTED",
        sellOrderStatus: "OPEN",
      },
    },
    {
      id: "sell-rejected",
      kind: "TERMINAL",
      expectedState: {
        buyOrderSubmitted: true,
        sellOrderSubmitted: false,
        buyOrderStatus: "OPEN",
        sellOrderStatus: "REJECTED",
      },
    },
    {
      id: "buy-cancel-recovered",
      kind: "TERMINAL",
      expectedState: {
        buyOrderSubmitted: true,
        sellOrderSubmitted: true,
        buyOrderStatus: "OPEN",
        sellOrderStatus: "OPEN",
      },
    },
    {
      id: "sell-cancel-recovered",
      kind: "TERMINAL",
      expectedState: {
        buyOrderSubmitted: true,
        sellOrderSubmitted: true,
        buyOrderStatus: "OPEN",
        sellOrderStatus: "OPEN",
      },
    },
    {
      id: "buy-expire-recovered",
      kind: "TERMINAL",
      expectedState: {
        buyOrderSubmitted: true,
        sellOrderSubmitted: true,
        buyOrderStatus: "OPEN",
        sellOrderStatus: "OPEN",
      },
    },
    {
      id: "sell-expire-recovered",
      kind: "TERMINAL",
      expectedState: {
        buyOrderSubmitted: true,
        sellOrderSubmitted: true,
        buyOrderStatus: "OPEN",
        sellOrderStatus: "OPEN",
      },
    },
  ],
  transitions: [
    {
      id: "open-both-orders",
      from: "start",
      to: "orders-open",
      eventType: "MARKET_TICK",
      guard: {
        type: "input-equals",
        key: "rejectSide",
        value: "NONE",
      },
    },
    {
      id: "reject-buy",
      from: "start",
      to: "buy-rejected",
      eventType: "MARKET_TICK",
      guard: {
        type: "input-equals",
        key: "rejectSide",
        value: "BUY",
      },
    },
    {
      id: "reject-sell",
      from: "start",
      to: "sell-rejected",
      eventType: "MARKET_TICK",
      guard: {
        type: "input-equals",
        key: "rejectSide",
        value: "SELL",
      },
    },
    {
      id: "buy-partial",
      from: "orders-open",
      to: "buy-partial",
      eventType: "BUY_PARTIAL_FILL",
      guard: {
        type: "order-status",
        side: "BUY",
        status: "OPEN",
      },
    },
    {
      id: "sell-partial-terminal",
      from: "buy-partial",
      to: "both-partial-buy-first",
      eventType: "SELL_PARTIAL_FILL",
      guard: {
        type: "order-status",
        side: "SELL",
        status: "OPEN",
      },
    },
    {
      id: "sell-partial-continue",
      from: "buy-partial",
      to: "sell-partial",
      eventType: "SELL_PARTIAL_FILL",
      guard: {
        type: "order-status",
        side: "SELL",
        status: "OPEN",
      },
    },
    {
      id: "buy-fill-after-sell-partial",
      from: "sell-partial",
      to: "buy-filled",
      eventType: "BUY_FILL",
      guard: {
        type: "order-status",
        side: "BUY",
        status: "PARTIALLY_FILLED",
      },
    },
    {
      id: "sell-fill-after-buy-fill",
      from: "buy-filled",
      to: "both-filled-buy-first",
      eventType: "SELL_FILL",
      guard: {
        type: "order-status",
        side: "SELL",
        status: "PARTIALLY_FILLED",
      },
    },
    {
      id: "sell-partial-first",
      from: "orders-open",
      to: "sell-partial-first",
      eventType: "SELL_PARTIAL_FILL",
      guard: {
        type: "order-status",
        side: "SELL",
        status: "OPEN",
      },
    },
    {
      id: "buy-partial-terminal",
      from: "sell-partial-first",
      to: "both-partial-sell-first",
      eventType: "BUY_PARTIAL_FILL",
      guard: {
        type: "order-status",
        side: "BUY",
        status: "OPEN",
      },
    },
    {
      id: "buy-partial-continue",
      from: "sell-partial-first",
      to: "buy-partial-first",
      eventType: "BUY_PARTIAL_FILL",
      guard: {
        type: "order-status",
        side: "BUY",
        status: "OPEN",
      },
    },
    {
      id: "sell-fill-after-buy-partial",
      from: "buy-partial-first",
      to: "sell-filled-first",
      eventType: "SELL_FILL",
      guard: {
        type: "order-status",
        side: "SELL",
        status: "PARTIALLY_FILLED",
      },
    },
    {
      id: "buy-fill-after-sell-fill",
      from: "sell-filled-first",
      to: "both-filled-sell-first",
      eventType: "BUY_FILL",
      guard: {
        type: "order-status",
        side: "BUY",
        status: "PARTIALLY_FILLED",
      },
    },
    {
      id: "buy-cancel",
      from: "orders-open",
      to: "buy-canceled",
      eventType: "BUY_CANCELED",
      guard: {
        type: "order-status",
        side: "BUY",
        status: "OPEN",
      },
    },
    {
      id: "buy-cancel-recover",
      from: "buy-canceled",
      to: "buy-cancel-recovered",
      eventType: "MARKET_TICK",
      guard: {
        type: "input-equals",
        key: "rejectSide",
        value: "NONE",
      },
    },
    {
      id: "sell-cancel",
      from: "orders-open",
      to: "sell-canceled",
      eventType: "SELL_CANCELED",
      guard: {
        type: "order-status",
        side: "SELL",
        status: "OPEN",
      },
    },
    {
      id: "sell-cancel-recover",
      from: "sell-canceled",
      to: "sell-cancel-recovered",
      eventType: "MARKET_TICK",
      guard: {
        type: "input-equals",
        key: "rejectSide",
        value: "NONE",
      },
    },
    {
      id: "buy-expire",
      from: "orders-open",
      to: "buy-expired",
      eventType: "BUY_EXPIRED",
      guard: {
        type: "order-status",
        side: "BUY",
        status: "OPEN",
      },
    },
    {
      id: "buy-expire-recover",
      from: "buy-expired",
      to: "buy-expire-recovered",
      eventType: "MARKET_TICK",
      guard: {
        type: "input-equals",
        key: "rejectSide",
        value: "NONE",
      },
    },
    {
      id: "sell-expire",
      from: "orders-open",
      to: "sell-expired",
      eventType: "SELL_EXPIRED",
      guard: {
        type: "order-status",
        side: "SELL",
        status: "OPEN",
      },
    },
    {
      id: "sell-expire-recover",
      from: "sell-expired",
      to: "sell-expire-recovered",
      eventType: "MARKET_TICK",
      guard: {
        type: "input-equals",
        key: "rejectSide",
        value: "NONE",
      },
    },
  ],
}

const normalMarketTick = {
  transitionId: "open-both-orders",
  event: MARKET_TICK,
}
const buyPartial = {
  transitionId: "buy-partial",
  event: {
    type: "BUY_PARTIAL_FILL",
    quantity: "2",
  },
}
const sellPartialTerminal = {
  transitionId: "sell-partial-terminal",
  event: {
    type: "SELL_PARTIAL_FILL",
    quantity: "2",
  },
}
const sellPartialContinue = {
  transitionId: "sell-partial-continue",
  event: {
    type: "SELL_PARTIAL_FILL",
    quantity: "2",
  },
}
const sellPartialFirst = {
  transitionId: "sell-partial-first",
  event: {
    type: "SELL_PARTIAL_FILL",
    quantity: "2",
  },
}
const buyPartialTerminal = {
  transitionId: "buy-partial-terminal",
  event: {
    type: "BUY_PARTIAL_FILL",
    quantity: "2",
  },
}
const buyPartialContinue = {
  transitionId: "buy-partial-continue",
  event: {
    type: "BUY_PARTIAL_FILL",
    quantity: "2",
  },
}

export const scenario = defineScenario({
  id: "RS-RUNTIME-GRAPH-002",
  family: "RS-RUNTIME",
  name: "Conservative BUY and Recovery Seller SELL execute concurrently through both fill orderings and lifecycle paths",
  priority: "P0",
  authority: [
    "apps/harvester/docs/domain/CONSERVATIVE_DOMAIN_SPECIFICATION.md",
    "apps/harvester/docs/domain/recovery-seller-domain-specification.md",
  ],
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
    fixture: RUNTIME_FIXTURE.name,
    input: BASE_INPUT,
    concurrentStrategies: [
      "CG_coinGrabber",
      "RS_recoverySeller",
    ],
    sharedMarket: BASE_INPUT.symbol,
  },
  when: [{
    type: "MARKET_TICK",
    price: "12.3",
  }],
  then: {
    requiredGraphPathMatrixExecuted: true,
  },
  mustNot: [
    "Submit real exchange orders or connect to a live broker.",
    "Read production credentials or account state.",
    "Write production trading or ledger persistence.",
  ],
  graph: GRAPH,
  subcases: [
    {
      id: "RS-RUNTIME-GRAPH-002A",
      description: "Both strategies retain open orders after partial BUY and SELL fills in BUY-first order",
      status: "PARTIAL",
      test: {
        file: "apps/harvester/test/scenarios/recovery-seller/runtime/rs-runtime-graph-concurrent-orders-002-conservative-buy-and-recovery-seller-sell-are-executable/execution.test.js",
        title: "Both strategies retain open orders after partial BUY and SELL fills in BUY-first order",
      },
      evidence: null,
      input: BASE_INPUT,
      graphSteps: [
        normalMarketTick,
        buyPartial,
        sellPartialTerminal,
      ],
      then: {
        buyOrderSubmitted: true,
        sellOrderSubmitted: true,
        buyOrderStatus: "PARTIALLY_FILLED",
        sellOrderStatus: "PARTIALLY_FILLED",
        buyExecutedQuantity: "2",
        sellExecutedQuantity: "2",
      },
    },
    {
      id: "RS-RUNTIME-GRAPH-002B",
      description: "Both strategies retain open orders after partial SELL and BUY fills in SELL-first order",
      status: "PARTIAL",
      test: {
        file: "apps/harvester/test/scenarios/recovery-seller/runtime/rs-runtime-graph-concurrent-orders-002-conservative-buy-and-recovery-seller-sell-are-executable/execution.test.js",
        title: "Both strategies retain open orders after partial SELL and BUY fills in SELL-first order",
      },
      evidence: null,
      input: BASE_INPUT,
      graphSteps: [
        normalMarketTick,
        sellPartialFirst,
        buyPartialTerminal,
      ],
      then: {
        buyOrderSubmitted: true,
        sellOrderSubmitted: true,
        buyOrderStatus: "PARTIALLY_FILLED",
        sellOrderStatus: "PARTIALLY_FILLED",
        buyExecutedQuantity: "2",
        sellExecutedQuantity: "2",
      },
    },
    {
      id: "RS-RUNTIME-GRAPH-002C",
      description: "Both open commitments complete after partial fills when BUY fills first",
      status: "PARTIAL",
      test: {
        file: "apps/harvester/test/scenarios/recovery-seller/runtime/rs-runtime-graph-concurrent-orders-002-conservative-buy-and-recovery-seller-sell-are-executable/execution.test.js",
        title: "Both open commitments complete after partial fills when BUY fills first",
      },
      evidence: null,
      input: BASE_INPUT,
      graphSteps: [
        normalMarketTick,
        buyPartial,
        sellPartialContinue,
        {
          transitionId: "buy-fill-after-sell-partial",
          event: {
            type: "BUY_FILL",
          },
        },
        {
          transitionId: "sell-fill-after-buy-fill",
          event: {
            type: "SELL_FILL",
          },
        },
      ],
      then: {
        buyOrderSubmitted: true,
        sellOrderSubmitted: true,
        buyOrderStatus: "FILLED",
        sellOrderStatus: "FILLED",
      },
    },
    {
      id: "RS-RUNTIME-GRAPH-002D",
      description: "Both open commitments complete after partial fills when SELL fills first",
      status: "PARTIAL",
      test: {
        file: "apps/harvester/test/scenarios/recovery-seller/runtime/rs-runtime-graph-concurrent-orders-002-conservative-buy-and-recovery-seller-sell-are-executable/execution.test.js",
        title: "Both open commitments complete after partial fills when SELL fills first",
      },
      evidence: null,
      input: BASE_INPUT,
      graphSteps: [
        normalMarketTick,
        sellPartialFirst,
        buyPartialContinue,
        {
          transitionId: "sell-fill-after-buy-partial",
          event: {
            type: "SELL_FILL",
          },
        },
        {
          transitionId: "buy-fill-after-sell-fill",
          event: {
            type: "BUY_FILL",
          },
        },
      ],
      then: {
        buyOrderSubmitted: true,
        sellOrderSubmitted: true,
        buyOrderStatus: "FILLED",
        sellOrderStatus: "FILLED",
      },
    },
    {
      id: "RS-RUNTIME-GRAPH-002E",
      description: "A Conservative BUY broker rejection does not prevent the Recovery Seller SELL",
      status: "PARTIAL",
      test: {
        file: "apps/harvester/test/scenarios/recovery-seller/runtime/rs-runtime-graph-concurrent-orders-002-conservative-buy-and-recovery-seller-sell-are-executable/execution.test.js",
        title: "A Conservative BUY broker rejection does not prevent the Recovery Seller SELL",
      },
      evidence: null,
      input: BUY_REJECTED_INPUT,
      graphSteps: [{
        transitionId: "reject-buy",
        event: MARKET_TICK,
      }],
      then: {
        buyOrderSubmitted: false,
        sellOrderSubmitted: true,
        buyOrderStatus: "REJECTED",
        sellOrderStatus: "OPEN",
      },
    },
    {
      id: "RS-RUNTIME-GRAPH-002F",
      description: "A Recovery Seller SELL broker rejection does not prevent the Conservative BUY",
      status: "PARTIAL",
      test: {
        file: "apps/harvester/test/scenarios/recovery-seller/runtime/rs-runtime-graph-concurrent-orders-002-conservative-buy-and-recovery-seller-sell-are-executable/execution.test.js",
        title: "A Recovery Seller SELL broker rejection does not prevent the Conservative BUY",
      },
      evidence: null,
      input: SELL_REJECTED_INPUT,
      graphSteps: [{
        transitionId: "reject-sell",
        event: MARKET_TICK,
      }],
      then: {
        buyOrderSubmitted: true,
        sellOrderSubmitted: false,
        buyOrderStatus: "OPEN",
        sellOrderStatus: "REJECTED",
      },
    },
    {
      id: "RS-RUNTIME-GRAPH-002G",
      description: "A canceled Conservative BUY is reconsidered on the next production market tick",
      status: "PARTIAL",
      test: {
        file: "apps/harvester/test/scenarios/recovery-seller/runtime/rs-runtime-graph-concurrent-orders-002-conservative-buy-and-recovery-seller-sell-are-executable/execution.test.js",
        title: "A canceled Conservative BUY is reconsidered on the next production market tick",
      },
      evidence: null,
      input: BASE_INPUT,
      graphSteps: [
        normalMarketTick,
        {
          transitionId: "buy-cancel",
          event: {
            type: "BUY_CANCELED",
          },
        },
        {
          transitionId: "buy-cancel-recover",
          event: MARKET_TICK,
        },
      ],
      then: {
        buyOrderSubmitted: true,
        sellOrderSubmitted: true,
        buyOrderStatus: "OPEN",
        sellOrderStatus: "OPEN",
      },
    },
    {
      id: "RS-RUNTIME-GRAPH-002H",
      description: "A canceled Recovery Seller SELL regains recovery coverage on the next production market tick",
      status: "PARTIAL",
      test: {
        file: "apps/harvester/test/scenarios/recovery-seller/runtime/rs-runtime-graph-concurrent-orders-002-conservative-buy-and-recovery-seller-sell-are-executable/execution.test.js",
        title: "A canceled Recovery Seller SELL regains recovery coverage on the next production market tick",
      },
      evidence: null,
      input: BASE_INPUT,
      graphSteps: [
        normalMarketTick,
        {
          transitionId: "sell-cancel",
          event: {
            type: "SELL_CANCELED",
          },
        },
        {
          transitionId: "sell-cancel-recover",
          event: MARKET_TICK,
        },
      ],
      then: {
        buyOrderSubmitted: true,
        sellOrderSubmitted: true,
        buyOrderStatus: "OPEN",
        sellOrderStatus: "OPEN",
      },
    },
    {
      id: "RS-RUNTIME-GRAPH-002I",
      description: "An expired Conservative BUY is reconsidered on the next production market tick",
      status: "PARTIAL",
      test: {
        file: "apps/harvester/test/scenarios/recovery-seller/runtime/rs-runtime-graph-concurrent-orders-002-conservative-buy-and-recovery-seller-sell-are-executable/execution.test.js",
        title: "An expired Conservative BUY is reconsidered on the next production market tick",
      },
      evidence: null,
      input: BASE_INPUT,
      graphSteps: [
        normalMarketTick,
        {
          transitionId: "buy-expire",
          event: {
            type: "BUY_EXPIRED",
          },
        },
        {
          transitionId: "buy-expire-recover",
          event: MARKET_TICK,
        },
      ],
      then: {
        buyOrderSubmitted: true,
        sellOrderSubmitted: true,
        buyOrderStatus: "OPEN",
        sellOrderStatus: "OPEN",
      },
    },
    {
      id: "RS-RUNTIME-GRAPH-002J",
      description: "An expired Recovery Seller SELL regains recovery coverage on the next production market tick",
      status: "PARTIAL",
      test: {
        file: "apps/harvester/test/scenarios/recovery-seller/runtime/rs-runtime-graph-concurrent-orders-002-conservative-buy-and-recovery-seller-sell-are-executable/execution.test.js",
        title: "An expired Recovery Seller SELL regains recovery coverage on the next production market tick",
      },
      evidence: null,
      input: BASE_INPUT,
      graphSteps: [
        normalMarketTick,
        {
          transitionId: "sell-expire",
          event: {
            type: "SELL_EXPIRED",
          },
        },
        {
          transitionId: "sell-expire-recover",
          event: MARKET_TICK,
        },
      ],
      then: {
        buyOrderSubmitted: true,
        sellOrderSubmitted: true,
        buyOrderStatus: "OPEN",
        sellOrderStatus: "OPEN",
      },
    },
  ],
  implementation: [
    "apps/harvester/test/scenarios/recovery-seller/executors/production-harvester-runtime.js",
    "apps/harvester/test/scenarios/recovery-seller/executors/production-harvester-runtime-execution.js",
    "apps/harvester/test/scenarios/recovery-seller/executors/production-harvester-runtime-ports.js",
  ],
  test: {
    file: "apps/harvester/test/scenarios/recovery-seller/runtime/rs-runtime-graph-concurrent-orders-002-conservative-buy-and-recovery-seller-sell-are-executable/execution.test.js",
    title: "RS-RUNTIME-GRAPH-002 executes the concurrent Conservative BUY and Recovery Seller SELL graph path matrix through HSR",
  },
  status: "PARTIAL",
  evidence: null,
  executionStatus: "EXECUTABLE",
  executable: true,
  readinessReasons: RUNTIME_SCENARIO_READINESS_REASONS,
  inputSchema: RUNTIME_FIXTURE.inputSchema,
  input: BASE_INPUT,
  execution: {
    executorId: "recovery-seller.production-harvester-runtime",
  },
})
