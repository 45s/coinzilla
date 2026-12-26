import test from "node:test"
import assert from "node:assert/strict"
import { EVENT, mapFact } from "./map-operational-state-fact.js"

function map({ record, state = {} }) {
  return mapFact({
    record: {
      factId: "fact-1",
      ...record,
    },
    orderIntents: state.orderIntents ?? new Map(),
    cancellationIntents: state.cancellationIntents ?? new Map(),
    strategyProjectors: state.strategyProjectors ?? [],
  })
}

test("account snapshot facts map to the canonical account snapshot event", () => {
  const data = {
    accountId: "account-1",
    balances: [],
  }
  assert.deepEqual(
    map({
      record: {
        factType: "ACCOUNT_SNAPSHOT_CAPTURED",
        data,
      },
    }),
    [{
      name: EVENT.ACCOUNT_SNAPSHOT,
      data,
    }],
  )
})

test("order submission intent mapping retains the intent for later outcome validation", () => {
  const orderIntents = new Map()
  const data = {
    clientOrderId: "client-1",
    symbol: "BTCUSDT",
    side: "BUY",
    type: "LIMIT",
    price: "100",
    quantity: "1",
  }
  const events = map({
    record: {
      factType: "ORDER_SUBMISSION_INTENT",
      data,
    },
    state: { orderIntents },
  })

  assert.equal(orderIntents.get("client-1"), data)
  assert.deepEqual(events, [{
    name: EVENT.SUBMISSION_REQUESTED,
    data: {
      ...data,
      status: "PENDING",
    },
  }])
})

test("submission outcomes without an earlier durable intent fail closed", () => {
  assert.throws(
    () => map({
      record: {
        factType: "ORDER_SUBMISSION_OUTCOME",
        data: {
          clientOrderId: "missing",
          outcome: "ACKNOWLEDGED",
        },
      },
    }),
    (error) => error.code === "HARVESTER_OPERATIONAL_STATE_SUBMISSION_OUTCOME_WITHOUT_INTENT",
  )
})

test("submission outcomes must match the exact original durable intent", () => {
  const orderIntents = new Map([[
    "client-1",
    {
      clientOrderId: "client-1",
      symbol: "BTCUSDT",
      side: "BUY",
      type: "LIMIT",
      price: "100",
      quantity: "1",
    },
  ]])

  assert.throws(
    () => map({
      record: {
        factType: "ORDER_SUBMISSION_OUTCOME",
        data: {
          clientOrderId: "client-1",
          symbol: "ETHUSDT",
          side: "BUY",
          type: "LIMIT",
          price: "100",
          quantity: "1",
          outcome: "ACKNOWLEDGED",
          brokerOrderId: "order-1",
          status: "NEW",
        },
      },
      state: { orderIntents },
    }),
    (error) => error.code === "HARVESTER_OPERATIONAL_STATE_ORDER_INTENT_MISMATCH",
  )
})

test("strategy projectors own strategy-specific facts before generic mapping", () => {
  const events = map({
    record: {
      factType: "STRATEGY_PAUSED",
      data: { strategyId: "conservative" },
    },
    state: {
      strategyProjectors: [{
        mapFact: () => [{
          name: "strategy.pause.projected",
          data: {},
        }],
      }],
    },
  })

  assert.deepEqual(events, [{
    name: "strategy.pause.projected",
    data: {},
  }])
})
