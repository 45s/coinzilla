import { defineScenario } from "../../../shared/define-scenario.js"
import {
  RUNTIME_FIXTURE,
  RUNTIME_SCENARIO_READINESS_REASONS,
} from "../../scenarios/runtime-factory.js"

import { StrategyId } from "../../../../../src/shared/domain/strategy-ids.js"

const BASE_INPUT = Object.freeze({
  ...RUNTIME_FIXTURE.input,
  investmentLimit: "10",
  orderQuantity: "5",
  externalOrdersPolicy: "IGNORE",
  conservativeBuyEnabled: true,
  conservativeInvestment: 100,
  conservativeOrderQuantity: 5,
  conservativeMinProfit: 0.2,
  rejectSide: "NONE",
  rejectStrategyId: "NONE",
})
const BUY_REJECTED_INPUT = Object.freeze({
  ...BASE_INPUT,
  rejectSide: "BUY",
  rejectStrategyId: StrategyId.COIN_GRABBER,
})
const SELL_REJECTED_INPUT = Object.freeze({
  ...BASE_INPUT,
  rejectSide: "SELL",
  rejectStrategyId: StrategyId.LEGACY_POSITION_REDUCER,
})

const INITIAL_MARKET_TICK = Object.freeze({
  type: "MARKET_TICK",
  price: "2",
})
const RECOVERY_BUY_FILL = Object.freeze({
  type: "BUY_FILL",
  strategyId: StrategyId.LEGACY_POSITION_REDUCER,
  price: "2",
})
const CONCURRENT_MARKET_TICK = Object.freeze({
  type: "MARKET_TICK",
  price: "12.3",
})
const RETRY_MARKET_TICK = Object.freeze({
  type: "MARKET_TICK",
  price: "12.4",
})
const GRAPH_TEST_FILE = "apps/harvester/test/scenarios/legacy-position-reducer/runtime/rs-runtime-graph-concurrent-orders-002-conservative-buy-and-recovery-seller-sell-are-executable/execution.test.js"
const GRAPH_TEST_TITLE = "RS-RUNTIME-GRAPH-002 verifies every required concurrent-order graph path through HSR"

function createGraphSubcase({ id, description, input, graphSteps, then }) {
  return {
    id,
    description,
    status: "PARTIAL",
    test: {
      file: GRAPH_TEST_FILE,
      title: GRAPH_TEST_TITLE,
    },
    evidence: null,
    input,
    graphSteps,
    then,
  }
}

const GRAPH = {
  startNodeId: "start",
  maxTransitions: 8,
  nodes: [
    {
      id: "start",
      kind: "STATE",
    },
    {
      id: "initial-orders-open",
      kind: "STATE",
    },
    {
      id: "recovery-buy-filled",
      kind: "CHECKPOINT",
    },
    {
      id: "concurrent-orders-open",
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
        recoveryBuyOrderStatus: "FILLED",
        recoveryBuyExecutedQuantity: "5",
        rejectedBuySubmissionCount: 0,
        rejectedRecoveryBuySubmissionCount: 0,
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
        recoveryBuyOrderStatus: "FILLED",
        recoveryBuyExecutedQuantity: "5",
        rejectedBuySubmissionCount: 0,
        rejectedRecoveryBuySubmissionCount: 0,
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
        recoveryBuyOrderStatus: "FILLED",
        recoveryBuyExecutedQuantity: "5",
        rejectedBuySubmissionCount: 0,
        rejectedRecoveryBuySubmissionCount: 0,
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
        recoveryBuyOrderStatus: "FILLED",
        recoveryBuyExecutedQuantity: "5",
        rejectedBuySubmissionCount: 0,
        rejectedRecoveryBuySubmissionCount: 0,
      },
    },
    {
      id: "buy-rejected",
      kind: "TERMINAL",
      expectedState: {
        buyOrderSubmitted: false,
        sellOrderSubmitted: false,
        buyOrderStatus: "REJECTED",
        sellOrderStatus: "NOT_SUBMITTED",
        recoveryBuyOrderStatus: "NOT_SUBMITTED",
        recoveryBuyExecutedQuantity: "0",
        rejectedBuySubmissionCount: 1,
        rejectedRecoveryBuySubmissionCount: 0,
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
        recoveryBuyOrderStatus: "FILLED",
        recoveryBuyExecutedQuantity: "5",
        rejectedBuySubmissionCount: 0,
        rejectedRecoveryBuySubmissionCount: 0,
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
        recoveryBuyOrderStatus: "FILLED",
        recoveryBuyExecutedQuantity: "5",
        rejectedBuySubmissionCount: 0,
        rejectedRecoveryBuySubmissionCount: 0,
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
        recoveryBuyOrderStatus: "FILLED",
        recoveryBuyExecutedQuantity: "5",
        rejectedBuySubmissionCount: 0,
        rejectedRecoveryBuySubmissionCount: 0,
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
        recoveryBuyOrderStatus: "FILLED",
        recoveryBuyExecutedQuantity: "5",
        rejectedBuySubmissionCount: 0,
        rejectedRecoveryBuySubmissionCount: 0,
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
        recoveryBuyOrderStatus: "FILLED",
        recoveryBuyExecutedQuantity: "5",
        rejectedBuySubmissionCount: 0,
        rejectedRecoveryBuySubmissionCount: 0,
      },
    },
  ],
  transitions: [
    {
      id: "initial-orders-open",
      from: "start",
      to: "initial-orders-open",
      eventType: "MARKET_TICK",
    },
    {
      id: "recovery-buy-filled",
      from: "initial-orders-open",
      to: "recovery-buy-filled",
      eventType: "BUY_FILL",
      guard: {
        type: "order-status",
        side: "BUY",
        strategyId: StrategyId.LEGACY_POSITION_REDUCER,
        status: "OPEN",
      },
    },
    {
      id: "concurrent-orders-open",
      from: "recovery-buy-filled",
      to: "concurrent-orders-open",
      eventType: "MARKET_TICK",
      guard: {
        type: "input-equals",
        key: "rejectSide",
        value: "NONE",
      },
    },
    {
      id: "buy-rejected",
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
      id: "sell-rejected",
      from: "recovery-buy-filled",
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
      from: "concurrent-orders-open",
      to: "buy-partial",
      eventType: "BUY_PARTIAL_FILL",
      guard: {
        type: "order-status",
        side: "BUY",
        strategyId: StrategyId.COIN_GRABBER,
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
        strategyId: StrategyId.LEGACY_POSITION_REDUCER,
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
        strategyId: StrategyId.LEGACY_POSITION_REDUCER,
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
        strategyId: StrategyId.COIN_GRABBER,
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
        strategyId: StrategyId.LEGACY_POSITION_REDUCER,
        status: "PARTIALLY_FILLED",
      },
    },
    {
      id: "sell-partial-first",
      from: "concurrent-orders-open",
      to: "sell-partial-first",
      eventType: "SELL_PARTIAL_FILL",
      guard: {
        type: "order-status",
        side: "SELL",
        strategyId: StrategyId.LEGACY_POSITION_REDUCER,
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
        strategyId: StrategyId.COIN_GRABBER,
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
        strategyId: StrategyId.COIN_GRABBER,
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
        strategyId: StrategyId.LEGACY_POSITION_REDUCER,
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
        strategyId: StrategyId.COIN_GRABBER,
        status: "PARTIALLY_FILLED",
      },
    },
    {
      id: "buy-cancel",
      from: "concurrent-orders-open",
      to: "buy-canceled",
      eventType: "BUY_CANCELED",
      guard: {
        type: "order-status",
        side: "BUY",
        strategyId: StrategyId.COIN_GRABBER,
        status: "OPEN",
      },
    },
    {
      id: "buy-cancel-recover",
      from: "buy-canceled",
      to: "buy-cancel-recovered",
      eventType: "MARKET_TICK",
    },
    {
      id: "sell-cancel",
      from: "concurrent-orders-open",
      to: "sell-canceled",
      eventType: "SELL_CANCELED",
      guard: {
        type: "order-status",
        side: "SELL",
        strategyId: StrategyId.LEGACY_POSITION_REDUCER,
        status: "OPEN",
      },
    },
    {
      id: "sell-cancel-recover",
      from: "sell-canceled",
      to: "sell-cancel-recovered",
      eventType: "MARKET_TICK",
    },
    {
      id: "buy-expire",
      from: "concurrent-orders-open",
      to: "buy-expired",
      eventType: "BUY_EXPIRED",
      guard: {
        type: "order-status",
        side: "BUY",
        strategyId: StrategyId.COIN_GRABBER,
        status: "OPEN",
      },
    },
    {
      id: "buy-expire-recover",
      from: "buy-expired",
      to: "buy-expire-recovered",
      eventType: "MARKET_TICK",
    },
    {
      id: "sell-expire",
      from: "concurrent-orders-open",
      to: "sell-expired",
      eventType: "SELL_EXPIRED",
      guard: {
        type: "order-status",
        side: "SELL",
        strategyId: StrategyId.LEGACY_POSITION_REDUCER,
        status: "OPEN",
      },
    },
    {
      id: "sell-expire-recover",
      from: "sell-expired",
      to: "sell-expire-recovered",
      eventType: "MARKET_TICK",
    },
  ],
}

const INITIAL_ORDERS_STEP = {
  transitionId: "initial-orders-open",
  event: INITIAL_MARKET_TICK,
}
const RECOVERY_BUY_STEP = {
  transitionId: "recovery-buy-filled",
  event: RECOVERY_BUY_FILL,
}
const CONCURRENT_ORDERS_STEP = {
  transitionId: "concurrent-orders-open",
  event: CONCURRENT_MARKET_TICK,
}
// The Legacy Position Reducer BUY fill establishes an active cycle before the two strategies open concurrent commitments.
const GRAPH_PREFIX = [
  INITIAL_ORDERS_STEP,
  RECOVERY_BUY_STEP,
  CONCURRENT_ORDERS_STEP,
]
const BUY_PARTIAL_STEP = {
  transitionId: "buy-partial",
  event: {
    type: "BUY_PARTIAL_FILL",
    strategyId: StrategyId.COIN_GRABBER,
    quantity: "2",
  },
}
const SELL_PARTIAL_TERMINAL_STEP = {
  transitionId: "sell-partial-terminal",
  event: {
    type: "SELL_PARTIAL_FILL",
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    quantity: "2",
  },
}
const SELL_PARTIAL_CONTINUE_STEP = {
  transitionId: "sell-partial-continue",
  event: {
    type: "SELL_PARTIAL_FILL",
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    quantity: "2",
  },
}
const SELL_PARTIAL_FIRST_STEP = {
  transitionId: "sell-partial-first",
  event: {
    type: "SELL_PARTIAL_FILL",
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    quantity: "2",
  },
}
const BUY_PARTIAL_TERMINAL_STEP = {
  transitionId: "buy-partial-terminal",
  event: {
    type: "BUY_PARTIAL_FILL",
    strategyId: StrategyId.COIN_GRABBER,
    quantity: "2",
  },
}
const BUY_PARTIAL_CONTINUE_STEP = {
  transitionId: "buy-partial-continue",
  event: {
    type: "BUY_PARTIAL_FILL",
    strategyId: StrategyId.COIN_GRABBER,
    quantity: "2",
  },
}
export const scenario = defineScenario({
  id: "RS-RUNTIME-GRAPH-002",
  family: "LPR-RUNTIME",
  name: "Conservative BUY and Legacy Position Reducer SELL execute concurrently through both fill orderings and lifecycle paths",
  priority: "P0",
  authority: [
    "apps/harvester/docs/domain/CONSERVATIVE_DOMAIN_SPECIFICATION.md",
    "apps/harvester/docs/domain/legacy-position-reducer-domain-specification.md",
  ],
  layer: "APPLICATION",
  configFields: [],
  covers: {
      rules: [
        "LPR_STRATEGY_OWNERSHIP_ISOLATION",
        "LPR_ACCOUNT_BASE_RESERVATION",
        "LPR_ACCOUNT_QUOTE_RESERVATION",
        "LPR_BUY_BUDGET_LIMIT",
        "LPR_NO_CROSS_SUBSIDY",
        "LPR_CUSTODY_CONSERVATION",
      ],
      decisions: [
        "LPR_BUY_ELIGIBILITY",
        "LPR_SELL_ELIGIBILITY",
        "LPR_ACCOUNT_ALLOCATION",
      ],
      states: [
        "ACCUMULATING",
        "SELL_SUBMITTED",
      ],
      transitions: [
        "LPR_ACCUMULATING_TO_SELL_SUBMITTED",
      ],
      invariants: [
        "LPR_STABLE_OWNERSHIP",
        "LPR_CUSTODY_CONSERVATION",
        "LPR_NO_CROSS_SUBSIDY",
        "LPR_ONE_SELL_PER_CYCLE",
        "LPR_RESERVATION_CONSERVATION",
      ],
    },
  given: {
    fixture: RUNTIME_FIXTURE.name,
    input: BASE_INPUT,
    concurrentStrategies: [
      StrategyId.COIN_GRABBER,
      StrategyId.LEGACY_POSITION_REDUCER,
    ],
    sharedMarket: BASE_INPUT.symbol,
  },
  when: [
    INITIAL_MARKET_TICK,
    RECOVERY_BUY_FILL,
    CONCURRENT_MARKET_TICK,
  ],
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
    createGraphSubcase({
      id: "RS-RUNTIME-GRAPH-002-A",
      description: "Conservative BUY and Legacy Position Reducer SELL both remain partial when BUY fills first",
      input: BASE_INPUT,
      graphSteps: [
        ...GRAPH_PREFIX,
        BUY_PARTIAL_STEP,
        SELL_PARTIAL_TERMINAL_STEP,
      ],
      then: {
        buyOrderSubmitted: true,
        sellOrderSubmitted: true,
        buyOrderStatus: "PARTIALLY_FILLED",
        sellOrderStatus: "PARTIALLY_FILLED",
        recoveryBuyOrderStatus: "FILLED",
        recoveryBuyExecutedQuantity: "5",
        rejectedBuySubmissionCount: 0,
        rejectedRecoveryBuySubmissionCount: 0,
        buyExecutedQuantity: "2",
        sellExecutedQuantity: "2",
      },
    }),
    createGraphSubcase({
      id: "RS-RUNTIME-GRAPH-002-B",
      description: "Conservative BUY and Legacy Position Reducer SELL both remain partial when SELL fills first",
      input: BASE_INPUT,
      graphSteps: [
        ...GRAPH_PREFIX,
        SELL_PARTIAL_FIRST_STEP,
        BUY_PARTIAL_TERMINAL_STEP,
      ],
      then: {
        buyOrderSubmitted: true,
        sellOrderSubmitted: true,
        buyOrderStatus: "PARTIALLY_FILLED",
        sellOrderStatus: "PARTIALLY_FILLED",
        recoveryBuyOrderStatus: "FILLED",
        recoveryBuyExecutedQuantity: "5",
        rejectedBuySubmissionCount: 0,
        rejectedRecoveryBuySubmissionCount: 0,
        buyExecutedQuantity: "2",
        sellExecutedQuantity: "2",
      },
    }),
    createGraphSubcase({
      id: "RS-RUNTIME-GRAPH-002-C",
      description: "Both concurrent orders complete when BUY partial and full fills precede SELL completion",
      input: BASE_INPUT,
      graphSteps: [
        ...GRAPH_PREFIX,
        BUY_PARTIAL_STEP,
        SELL_PARTIAL_CONTINUE_STEP,
        {
          transitionId: "buy-fill-after-sell-partial",
          event: {
            type: "BUY_FILL",
            strategyId: StrategyId.COIN_GRABBER,
            price: "12.3",
          },
        },
        {
          transitionId: "sell-fill-after-buy-fill",
          event: {
            type: "SELL_FILL",
            strategyId: StrategyId.LEGACY_POSITION_REDUCER,
            price: "13.0",
          },
        },
      ],
      then: {
        buyOrderSubmitted: true,
        sellOrderSubmitted: true,
        buyOrderStatus: "FILLED",
        sellOrderStatus: "FILLED",
        recoveryBuyOrderStatus: "FILLED",
        recoveryBuyExecutedQuantity: "5",
        rejectedBuySubmissionCount: 0,
        rejectedRecoveryBuySubmissionCount: 0,
      },
    }),
    createGraphSubcase({
      id: "RS-RUNTIME-GRAPH-002-D",
      description: "Both concurrent orders complete when SELL partial and full fills precede BUY completion",
      input: BASE_INPUT,
      graphSteps: [
        ...GRAPH_PREFIX,
        SELL_PARTIAL_FIRST_STEP,
        BUY_PARTIAL_CONTINUE_STEP,
        {
          transitionId: "sell-fill-after-buy-partial",
          event: {
            type: "SELL_FILL",
            strategyId: StrategyId.LEGACY_POSITION_REDUCER,
            price: "13.0",
          },
        },
        {
          transitionId: "buy-fill-after-sell-fill",
          event: {
            type: "BUY_FILL",
            strategyId: StrategyId.COIN_GRABBER,
            price: "12.3",
          },
        },
      ],
      then: {
        buyOrderSubmitted: true,
        sellOrderSubmitted: true,
        buyOrderStatus: "FILLED",
        sellOrderStatus: "FILLED",
        recoveryBuyOrderStatus: "FILLED",
        recoveryBuyExecutedQuantity: "5",
        rejectedBuySubmissionCount: 0,
        rejectedRecoveryBuySubmissionCount: 0,
      },
    }),
    createGraphSubcase({
      id: "RS-RUNTIME-GRAPH-002-E",
      description: "A rejected Legacy Position Reducer SELL leaves the Conservative BUY order open",
      input: SELL_REJECTED_INPUT,
      graphSteps: [
        INITIAL_ORDERS_STEP,
        RECOVERY_BUY_STEP,
        {
          transitionId: "sell-rejected",
          event: CONCURRENT_MARKET_TICK,
        },
      ],
      then: {
        buyOrderSubmitted: true,
        sellOrderSubmitted: false,
        buyOrderStatus: "OPEN",
        sellOrderStatus: "REJECTED",
        recoveryBuyOrderStatus: "FILLED",
        recoveryBuyExecutedQuantity: "5",
        rejectedBuySubmissionCount: 0,
        rejectedRecoveryBuySubmissionCount: 0,
      },
    }),
    createGraphSubcase({
      id: "RS-RUNTIME-GRAPH-002-F",
      description: "A rejected Conservative BUY prevents Legacy Position Reducer BUY admission while the shared market is paused",
      input: BUY_REJECTED_INPUT,
      graphSteps: [{
        transitionId: "buy-rejected",
        event: INITIAL_MARKET_TICK,
      }],
      then: {
        buyOrderSubmitted: false,
        sellOrderSubmitted: false,
        buyOrderStatus: "REJECTED",
        sellOrderStatus: "NOT_SUBMITTED",
        recoveryBuyOrderStatus: "NOT_SUBMITTED",
        recoveryBuyExecutedQuantity: "0",
        rejectedBuySubmissionCount: 1,
        rejectedRecoveryBuySubmissionCount: 0,
      },
    }),
    createGraphSubcase({
      id: "RS-RUNTIME-GRAPH-002-G",
      description: "A canceled Conservative BUY is reconsidered while the Legacy Position Reducer SELL remains open",
      input: BASE_INPUT,
      graphSteps: [
        ...GRAPH_PREFIX,
        {
          transitionId: "buy-cancel",
          event: {
            type: "BUY_CANCELED",
            strategyId: StrategyId.COIN_GRABBER,
          },
        },
        {
          transitionId: "buy-cancel-recover",
          event: RETRY_MARKET_TICK,
        },
      ],
      then: {
        buyOrderSubmitted: true,
        sellOrderSubmitted: true,
        buyOrderStatus: "OPEN",
        sellOrderStatus: "OPEN",
        recoveryBuyOrderStatus: "FILLED",
        recoveryBuyExecutedQuantity: "5",
        rejectedBuySubmissionCount: 0,
        rejectedRecoveryBuySubmissionCount: 0,
      },
    }),
    createGraphSubcase({
      id: "RS-RUNTIME-GRAPH-002-H",
      description: "A canceled Legacy Position Reducer SELL is reconsidered while the Conservative BUY remains open",
      input: BASE_INPUT,
      graphSteps: [
        ...GRAPH_PREFIX,
        {
          transitionId: "sell-cancel",
          event: {
            type: "SELL_CANCELED",
            strategyId: StrategyId.LEGACY_POSITION_REDUCER,
          },
        },
        {
          transitionId: "sell-cancel-recover",
          event: RETRY_MARKET_TICK,
        },
      ],
      then: {
        buyOrderSubmitted: true,
        sellOrderSubmitted: true,
        buyOrderStatus: "OPEN",
        sellOrderStatus: "OPEN",
        recoveryBuyOrderStatus: "FILLED",
        recoveryBuyExecutedQuantity: "5",
        rejectedBuySubmissionCount: 0,
        rejectedRecoveryBuySubmissionCount: 0,
      },
    }),
    createGraphSubcase({
      id: "RS-RUNTIME-GRAPH-002-I",
      description: "An expired Conservative BUY is reconsidered while the Legacy Position Reducer SELL remains open",
      input: BASE_INPUT,
      graphSteps: [
        ...GRAPH_PREFIX,
        {
          transitionId: "buy-expire",
          event: {
            type: "BUY_EXPIRED",
            strategyId: StrategyId.COIN_GRABBER,
          },
        },
        {
          transitionId: "buy-expire-recover",
          event: RETRY_MARKET_TICK,
        },
      ],
      then: {
        buyOrderSubmitted: true,
        sellOrderSubmitted: true,
        buyOrderStatus: "OPEN",
        sellOrderStatus: "OPEN",
        recoveryBuyOrderStatus: "FILLED",
        recoveryBuyExecutedQuantity: "5",
        rejectedBuySubmissionCount: 0,
        rejectedRecoveryBuySubmissionCount: 0,
      },
    }),
    createGraphSubcase({
      id: "RS-RUNTIME-GRAPH-002-J",
      description: "An expired Legacy Position Reducer SELL is reconsidered while the Conservative BUY remains open",
      input: BASE_INPUT,
      graphSteps: [
        ...GRAPH_PREFIX,
        {
          transitionId: "sell-expire",
          event: {
            type: "SELL_EXPIRED",
            strategyId: StrategyId.LEGACY_POSITION_REDUCER,
          },
        },
        {
          transitionId: "sell-expire-recover",
          event: RETRY_MARKET_TICK,
        },
      ],
      then: {
        buyOrderSubmitted: true,
        sellOrderSubmitted: true,
        buyOrderStatus: "OPEN",
        sellOrderStatus: "OPEN",
        recoveryBuyOrderStatus: "FILLED",
        recoveryBuyExecutedQuantity: "5",
        rejectedBuySubmissionCount: 0,
        rejectedRecoveryBuySubmissionCount: 0,
      },
    }),
  ],
  implementation: [
    "apps/harvester/test/scenarios/legacy-position-reducer/executors/production-harvester-runtime.js",
    "apps/harvester/test/scenarios/legacy-position-reducer/executors/production-harvester-runtime-execution.js",
    "apps/harvester/test/scenarios/legacy-position-reducer/executors/production-harvester-runtime-ports.js",
  ],
  test: {
    file: "apps/harvester/test/scenarios/legacy-position-reducer/runtime/rs-runtime-graph-concurrent-orders-002-conservative-buy-and-recovery-seller-sell-are-executable/execution.test.js",
    title: "RS-RUNTIME-GRAPH-002 verifies every required concurrent-order graph path through HSR",
  },
  status: "PARTIAL",
  evidence: null,
  executionStatus: "BLOCKED",
  executable: false,
  readinessReasons: Object.freeze([
    ...RUNTIME_SCENARIO_READINESS_REASONS,
    "Cross-strategy concurrent BUY/SELL lifecycle proof is incomplete; see issue #2088.",
  ]),
  inputSchema: RUNTIME_FIXTURE.inputSchema,
  input: BASE_INPUT,
  execution: {
    executorId: "legacy-position-reducer.production-harvester-runtime",
  },
})
