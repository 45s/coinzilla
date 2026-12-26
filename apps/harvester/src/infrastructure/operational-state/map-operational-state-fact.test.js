import test from "node:test"
import assert from "node:assert/strict"
import { EVENT,
  mapFact } from "./map-operational-state-fact.js"

function map({ record,
  state = {} }) {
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


test("maps cancellation intents and terminal or uncertain cancellation outcomes", () => {
  const orderIntents = new Map([["client-1", { clientOrderId: "client-1",
    symbol: "BTCUSDT",
    side: "BUY",
    type: "LIMIT",
    price: "10",
    quantity: "1" }]])
  const cancellationIntents = new Map()
  const intent = { clientOrderId: "client-1",
    symbol: "BTCUSDT",
    side: "BUY",
    type: "LIMIT",
    price: "10",
    quantity: "1",
    brokerOrderId: "broker-1",
    executedQuantity: "0",
    reason: "USER_REQUESTED",
    status: "OPEN" }
  assert.equal(map({ record: { factType: "ORDER_CANCELLATION_INTENT",
    data: intent },
    state: { orderIntents,
    cancellationIntents } })[0].name, EVENT.CANCEL_REQUESTED)
  assert.throws(() => map({ record: { factType: "ORDER_CANCELLATION_INTENT",
    data: intent },
    state: { orderIntents,
    cancellationIntents } }), (error) => error.code === "HARVESTER_OPERATIONAL_STATE_DUPLICATE_PENDING_CANCELLATION")
  const canceled = map({ record: { factType: "ORDER_CANCELLATION_OUTCOME",
    data: { ...intent,
    outcome: "CANCELED" } },
    state: { orderIntents,
    cancellationIntents } })
  assert.equal(canceled[0].name, EVENT.CANCELLED)
  cancellationIntents.set("client-1", intent)
  const unknown = map({ record: { factType: "ORDER_CANCELLATION_OUTCOME",
    data: { ...intent,
    outcome: "UNKNOWN" } },
    state: { orderIntents,
    cancellationIntents } })
  assert.equal(unknown[0].name, EVENT.CANCEL_FAILED)
})

test("maps fills without optional provenance and validates provider-attributed fills", () => {
  const fill = { fillId: "fill-1",
    tradeId: "trade-1",
    brokerOrderId: "broker-1",
    clientOrderId: null,
    symbol: "BTCUSDT",
    side: "BUY",
    price: "10",
    quantity: "1",
    quoteQuantity: "10",
    liquidityRole: "MAKER",
    executedAt: null,
    commissionStatus: "COMPLETE",
    commissions: [{ amount: "0.1",
    assetId: "asset:BNB",
    assetCode: "BNB",
    quoteValue: null }] }
  const mapped = map({ record: { factType: "EXECUTION_FILL_APPLIED",
    data: fill } })
  assert.equal(mapped[0].data.commissions[0].asset, "BNB")
  const providerFill = { ...fill,
    clientOrderId: "client-1",
    providerInstanceId: "binance-primary",
    providerType: "binance",
    accountId: "account-1" }
  const orderIntents = new Map([["client-1", { clientOrderId: "client-1",
    providerInstanceId: "binance-primary",
    providerType: "binance",
    accountId: "account-1",
    symbol: "BTCUSDT",
    side: "BUY" }]])
  assert.equal(map({ record: { factType: "EXECUTION_FILL_APPLIED",
    data: providerFill },
    state: { orderIntents } })[0].name, EVENT.FILL_APPLIED)
  assert.throws(() => map({ record: { factType: "EXECUTION_FILL_APPLIED",
    data: providerFill } }), (error) => error.code === "HARVESTER_OPERATIONAL_STATE_FILL_WITHOUT_INTENT")
})

test("allows strategy decorators to replace generic mappings and preserves unknown facts", () => {
  const events = map({ record: { factType: "UNKNOWN_FACT",
    data: {} },
    state: { strategyProjectors: [{ mapFact: () => [],
    decorateMappedFact: () => [{ name: "decorated",
    data: {} }] }] } })
  assert.deepEqual(events, [{ name: "decorated",
    data: {} }])
  assert.deepEqual(map({ record: { factType: "UNKNOWN_FACT",
    data: {} } }), [])
})
