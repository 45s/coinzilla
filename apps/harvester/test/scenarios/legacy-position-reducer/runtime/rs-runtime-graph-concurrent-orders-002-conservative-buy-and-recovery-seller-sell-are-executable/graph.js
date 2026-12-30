import { StrategyId } from "../../../../../src/shared/domain/strategy-ids.js"

export const INITIAL_MARKET_TICK = Object.freeze({
  type: "MARKET_TICK",
  price: "2",
})
export const RECOVERY_BUY_FILL = Object.freeze({
  type: "BUY_FILL",
  strategyId: StrategyId.LEGACY_POSITION_REDUCER,
  price: "2",
})
export const CONCURRENT_MARKET_TICK = Object.freeze({
  type: "MARKET_TICK",
  price: "12.3",
})

export const GRAPH = {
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

export const INITIAL_ORDERS_STEP = {
  transitionId: "initial-orders-open",
  event: INITIAL_MARKET_TICK,
}
export const RECOVERY_BUY_STEP = {
  transitionId: "recovery-buy-filled",
  event: RECOVERY_BUY_FILL,
}
const CONCURRENT_ORDERS_STEP = {
  transitionId: "concurrent-orders-open",
  event: CONCURRENT_MARKET_TICK,
}
// The Legacy Position Reducer BUY fill establishes an active cycle before the two strategies open concurrent commitments.
export const GRAPH_PREFIX = [
  INITIAL_ORDERS_STEP,
  RECOVERY_BUY_STEP,
  CONCURRENT_ORDERS_STEP,
]
export const BUY_PARTIAL_STEP = {
  transitionId: "buy-partial",
  event: {
    type: "BUY_PARTIAL_FILL",
    strategyId: StrategyId.COIN_GRABBER,
    quantity: "2",
  },
}
export const SELL_PARTIAL_TERMINAL_STEP = {
  transitionId: "sell-partial-terminal",
  event: {
    type: "SELL_PARTIAL_FILL",
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    quantity: "2",
  },
}
export const SELL_PARTIAL_CONTINUE_STEP = {
  transitionId: "sell-partial-continue",
  event: {
    type: "SELL_PARTIAL_FILL",
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    quantity: "2",
  },
}
export const SELL_PARTIAL_FIRST_STEP = {
  transitionId: "sell-partial-first",
  event: {
    type: "SELL_PARTIAL_FILL",
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    quantity: "2",
  },
}
export const BUY_PARTIAL_TERMINAL_STEP = {
  transitionId: "buy-partial-terminal",
  event: {
    type: "BUY_PARTIAL_FILL",
    strategyId: StrategyId.COIN_GRABBER,
    quantity: "2",
  },
}
export const BUY_PARTIAL_CONTINUE_STEP = {
  transitionId: "buy-partial-continue",
  event: {
    type: "BUY_PARTIAL_FILL",
    strategyId: StrategyId.COIN_GRABBER,
    quantity: "2",
  },
}
