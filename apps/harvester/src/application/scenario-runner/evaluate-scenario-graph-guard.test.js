import assert from "node:assert/strict"
import test from "node:test"
import {
  evaluateScenarioGraphGuard,
  getAvailableScenarioGraphTransitionIds,
} from "./evaluate-scenario-graph-guard.js"

test("graph guard evaluator accepts unguarded transitions", () => {
  assert.equal(evaluateScenarioGraphGuard(), true)
})

test("graph input-equals guards match the selected session profile", () => {
  const guard = {
    type: "input-equals",
    key: "rejectSide",
    value: "BUY",
  }
  assert.equal(evaluateScenarioGraphGuard({
    guard,
    input: {
      rejectSide: "BUY",
    },
  }), true)
  assert.equal(evaluateScenarioGraphGuard({
    guard,
    input: {
      rejectSide: "SELL",
    },
  }), false)
  assert.equal(evaluateScenarioGraphGuard({
    guard,
    input: {},
  }), false)
})

test("graph order-status guards match the latest production business state", () => {
  assert.equal(evaluateScenarioGraphGuard({
    guard: {
      type: "order-status",
      side: "SELL",
      status: "PARTIALLY_FILLED",
    },
    businessState: {
      sellOrderStatus: "PARTIALLY_FILLED",
    },
  }), true)
  assert.equal(evaluateScenarioGraphGuard({
    guard: {
      type: "order-status",
      side: "BUY",
      status: "OPEN",
    },
    businessState: {
      buyOrderStatus: "PARTIALLY_FILLED",
    },
  }), false)
})

test("graph order-status guards distinguish concurrent strategy-owned BUY orders", () => {
  const businessState = {
    orders: [
      {
        strategyId: "CG_coinGrabber",
        side: "BUY",
        status: "REJECTED",
      },
      {
        strategyId: "CG_coinGrabber",
        side: "BUY",
        status: "OPEN",
      },
      {
        strategyId: "RS_recoverySeller",
        side: "BUY",
        status: "FILLED",
      },
      {
        strategyId: "RS_recoverySeller",
        side: "SELL",
        status: "PARTIALLY_FILLED",
      },
    ],
  }
  assert.equal(evaluateScenarioGraphGuard({
    guard: {
      type: "order-status",
      side: "BUY",
      strategyId: "RS_recoverySeller",
      status: "FILLED",
    },
    businessState,
  }), true, "A Recovery Seller BUY guard must select its own filled order.")
  assert.equal(evaluateScenarioGraphGuard({
    guard: {
      type: "order-status",
      side: "BUY",
      strategyId: "CG_coinGrabber",
      status: "OPEN",
    },
    businessState,
  }), true, "A Conservative BUY guard must select its own open order.")
})

test("graph order-status guards reject mismatched strategy-owned orders", () => {
  const businessState = {
    orders: [
      {
        strategyId: "CG_coinGrabber",
        side: "BUY",
        status: "REJECTED",
      },
      {
        strategyId: "CG_coinGrabber",
        side: "BUY",
        status: "OPEN",
      },
      {
        strategyId: "RS_recoverySeller",
        side: "BUY",
        status: "FILLED",
      },
      {
        strategyId: "RS_recoverySeller",
        side: "SELL",
        status: "PARTIALLY_FILLED",
      },
    ],
  }
  assert.equal(evaluateScenarioGraphGuard({
    guard: {
      type: "order-status",
      side: "BUY",
      strategyId: "CG_coinGrabber",
      status: "FILLED",
    },
    businessState,
  }), false, "A Conservative BUY guard must not match a rejected or differently owned order.")
  assert.equal(evaluateScenarioGraphGuard({
    guard: {
      type: "order-status",
      side: "SELL",
      strategyId: "RS_recoverySeller",
      status: "OPEN",
    },
    businessState,
  }), false, "A Recovery Seller SELL guard must not match a partially filled order.")
})

test("unsupported graph guards fail closed", () => {
  assert.equal(evaluateScenarioGraphGuard({
    guard: {
      type: "arbitrary-code",
    },
    input: {},
    businessState: {},
  }), false)
})

test("available graph transitions include only outgoing edges with satisfied guards", () => {
  const graph = {
    transitions: [
      {
        id: "open",
        from: "start",
        to: "orders-open",
        eventType: "MARKET_TICK",
      }, {
        id: "reject-buy",
        from: "start",
        to: "buy-rejected",
        eventType: "MARKET_TICK",
        guard: {
          type: "input-equals",
          key: "rejectSide",
          value: "BUY",
        },
      }, {
        id: "fill-sell",
        from: "start",
        to: "sell-filled",
        eventType: "SELL_FILL",
        guard: {
          type: "order-status",
          side: "SELL",
          status: "OPEN",
        },
      }, {
        id: "unrelated",
        from: "other",
        to: "elsewhere",
        eventType: "MARKET_TICK",
      },
    ],
  }
  assert.deepEqual(getAvailableScenarioGraphTransitionIds({
    graph,
    currentNodeId: "start",
    input: {
      rejectSide: "BUY",
    },
    businessState: {
      sellOrderStatus: "OPEN",
    },
  }), [
    "open",
    "reject-buy",
    "fill-sell",
  ])
})
