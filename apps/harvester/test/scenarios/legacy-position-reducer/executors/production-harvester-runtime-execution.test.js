import assert from "node:assert/strict"
import test from "node:test"
import { StrategyId } from "../../../../src/shared/domain/strategy-ids.js"
import {
  Asset,
  CanonicalOrder,
  Market,
  Money,
  Quantity,
} from "../../../bootstrap/broker-test-support.js"
import {
  createLegacyPositionReducerHarvesterRuntimeOptions,
  createScenarioOperationalStateStore,
} from "./production-harvester-runtime-ports.js"
import { scenario as arbProductionConfigScenario } from "../runtime/rs-runtime-arb-production-config-sell-001/scenario.js"
import { scenario as lineaProductionConfigScenario } from "../runtime/rs-runtime-linea-production-config-sell-001/scenario.js"
import { scenario as adaProductionConfigScenario } from "../runtime/rs-runtime-ada-production-config-sell-001/scenario.js"
import {
  applyRecoverySellerProductionGraphEvent,
  captureRecoverySellerProductionGraphEvidence,
  evaluateRecoverySellerProductionGraphGuard,
} from "./production-harvester-runtime-execution.js"

const baseAsset = new Asset({
  id: "zro",
  code: "ZRO",
})
const quoteAsset = new Asset({
  id: "usdt",
  code: "USDT",
})
const market = new Market({
  venue: "binance",
  symbol: "ZROUSDT",
  baseAsset,
  quoteAsset,
})

function createOpenOrder({ side = "BUY" } = {}) {
  return new CanonicalOrder({
    clientOrderId: `graph-${side.toLowerCase()}-1`,
    brokerOrderId: `broker-${side.toLowerCase()}-1`,
    providerInstanceId: "scenario-runner-simulation",
    providerType: "binance",
    accountId: "scenario-account",
    market,
    side,
    type: "LIMIT_MAKER",
    limitPrice: new Money({
      amount: "12.3",
      asset: quoteAsset,
    }),
    originalQuantity: new Quantity({
      amount: "5",
      asset: baseAsset,
    }),
    executedQuantity: new Quantity({
      amount: "0",
      asset: baseAsset,
    }),
    status: "OPEN",
    createdAt: 1,
    acknowledgedAt: 1,
    updatedAt: 1,
  })
}

function createGraphUserDataEventHandler({ events, ownership, portfolio, getUserDataState, setUserDataState }) {
  return async (event) => {
    events.push(event)
    const eventSequence = getUserDataState().eventSequence + 1
    const { fill } = event
    if (fill) {
      portfolio.appliedFillIds.push(fill.id)
      portfolio.appliedFillFingerprints.push({
        id: fill.id,
        strategyId: ownership.strategyId,
        positionId: ownership.positionId,
      })
    }
    const processedEvent = {
      eventSequence,
      eventType: event.eventType,
      executionType: event.executionType,
      fillId: fill?.id ?? null,
      waitingForTerminalState: false,
      terminalFillHistoryReconciled: true,
    }
    setUserDataState({
      ...getUserDataState(),
      eventSequence,
      lastProcessedEvent: processedEvent,
      ...(fill ? { lastProcessedFillEvent: processedEvent } : {}),
    })
    return { ok: true }
  }
}

function createGraphEventScenarioContext({ order, ownership, events, portfolio, appliedFills, getUserDataState, setUserDataState }) {
  return {
    brokerState: {
      canonicalOrdersByBrokerId: new Map([[order.brokerOrderId, order]]),
      fillHistoryByOrder: new Map(),
    },
    store: {
      getRecords: () => [],
    },
    submissions: [{
      strategyId: ownership.strategyId,
      side: order.side,
      acknowledgedOrder: order,
    }],
    setOrderOwnershipReader: ({ readOwnership }) => {
      assert.equal(typeof readOwnership, "function")
    },
    market,
    baseAsset,
    quoteAsset,
    input: { priceIncrement: "0.001" },
    now: () => 2,
    emitUserDataEvent: createGraphUserDataEventHandler({
      events,
      ownership,
      portfolio,
      getUserDataState,
      setUserDataState,
    }),
    applyFillToBalances: (fill) => appliedFills.push(fill),
    getBlockedBrokerOperations: () => [],
  }
}

function createGraphEventContext({ order }) {
  const events = []
  const appliedFills = []
  const ownership = {
    strategyId: order.side === "BUY" ? StrategyId.COIN_GRABBER : StrategyId.LEGACY_POSITION_REDUCER,
    positionId: `graph-position:${order.side.toLowerCase()}`,
  }
  const portfolio = {
    positions: [],
    appliedFillIds: [],
    appliedFillFingerprints: [],
  }
  let userDataState = {
    eventSequence: 0,
    ready: true,
    accountingFailed: false,
    safetyHaltRequired: false,
    requiresReconciliation: false,
  }
  const getUserDataState = () => userDataState
  const setUserDataState = (nextState) => {
    userDataState = nextState
  }
  const scenarioContext = createGraphEventScenarioContext({
    order,
    ownership,
    events,
    portfolio,
    appliedFills,
    getUserDataState,
    setUserDataState,
  })
  return {
    context: {
      harvester: {
        portfolio,
        getOrderOwnership: () => ownership,
        drainUserDataEvents: async () => getUserDataState(),
        refreshAccountSnapshot: async () => ({
          balances: [],
        }),
      },
      scenarioContext,
    },
    events,
    appliedFills,
    isQueueDrained: () => getUserDataState().eventSequence > 0,
    scenarioContext,
  }
}

const TERMINAL_GRAPH_DEFINITION = {
  id: "RS-GRAPH-TERMINAL-ORACLE-001",
  then: {
    buyOrderSubmitted: false,
  },
  graph: {
    nodes: [{
      id: "buy-submitted",
      kind: "TERMINAL",
      expectedState: {
        buyOrderSubmitted: true,
      },
    }],
  },
}
const TERMINAL_GRAPH_CONTEXT = createGraphEventContext({
  order: createOpenOrder(),
}).context

test("production graph evidence uses the selected terminal node Then oracle", () => {
  const evidence = captureRecoverySellerProductionGraphEvidence({
    definition: TERMINAL_GRAPH_DEFINITION,
    transition: {
      eventType: "MARKET_TICK",
    },
    event: {
      type: "MARKET_TICK",
      price: "12.3",
    },
    toNodeId: "buy-submitted",
    context: TERMINAL_GRAPH_CONTEXT,
    result: {
      eventType: "MARKET_TICK",
    },
  })
  const terminalAssertion = evidence.assertions.find((assertion) =>
    assertion.name.includes("buyOrderSubmitted"))
  assert.deepEqual(terminalAssertion, {
    name: 'terminal production graph business state matches canonical Then field "buyOrderSubmitted"',
    actual: true,
    expected: true,
    passed: true,
  })
  assert.equal(evidence.assertions.every((assertion) => assertion.passed), true)
  assert.deepEqual(evidence.businessState.orderIdentities, [{
    strategyId: StrategyId.COIN_GRABBER,
    side: "BUY",
    brokerOrderId: "broker-buy-1",
    clientOrderId: "graph-buy-1",
  }], "Production graph evidence must expose the actual broker/client order identity instead of comparing missing fields.")
})

test("scenario operational-state append completes synchronously for lifecycle durability", () => {
  const store = createScenarioOperationalStateStore({
    runtimeSessionId: "hsr-synchronous-store-test",
    now: () => 1_800_000_000_000,
  })

  const result = store.append({
    factId: "hsr-synchronous-store-test:intent",
    factType: "RECOVERY_SELLER_ORDER_INTENT_RECORDED",
    data: {
      clientOrderId: "hsr-synchronous-store-test-order",
    },
  })

  assert.equal(
    typeof result?.then,
    "undefined",
    "The in-memory HSR store must satisfy the synchronous lifecycle durability callback contract.",
  )
  assert.equal(result.ok, true)
  assert.equal(result.data.durable, true)
})

function createGraphMarketTickContext() {
  const calls = []
  let currentTime = 1_000
  const scenarioContext = {
    market,
    input: {
      priceIncrement: "0.001",
    },
    now: () => currentTime,
    advanceClock: (milliseconds) => {
      currentTime += milliseconds
      calls.push(`advance:${milliseconds}`)
    },
    startMarketDataOnce: async ({ startMarketData }) => {
      calls.push("start-market-data")
      await startMarketData()
    },
    setOrderOwnershipReader: () => {},
    setCurrentPrice: (price) => calls.push(`set-price:${price}`),
    emitBookTicker: async (...args) => {
      const [symbol, bookTicker] = args
      calls.push(`book:${symbol}:${bookTicker.timestamp}`)
      return {
        ok: true,
        data: {
          updated: true,
        },
      }
    },
    emitPrice: async (...args) => {
      const [symbol, priceEvent] = args
      calls.push(`price:${symbol}:${priceEvent.timestamp}`)
      return {
        ok: true,
      }
    },
  }
  return {
    calls,
    context: {
      harvester: {
        startMarketData: async () => calls.push("start-market-data-runtime"),
        getOrderOwnership: () => ({
          strategyId: StrategyId.COIN_GRABBER,
          positionId: "graph-position:buy",
        }),
      },
      scenarioContext,
    },
  }
}

test("production graph market ticks advance the shared clock and publish book data before price", async () => {
  const { calls, context } = createGraphMarketTickContext()
  const result = await applyRecoverySellerProductionGraphEvent({
    event: {
      type: "MARKET_TICK",
      price: "12.3",
    },
    context,
  })

  assert.equal(result.eventType, "MARKET_TICK")
  assert.deepEqual(calls, [
    "start-market-data",
    "start-market-data-runtime",
    "advance:1000",
    "set-price:12.3",
    "book:ZROUSDT:2000",
    "price:ZROUSDT:2000",
  ])
})

test("production graph applies partial and remaining BUY fills through the user-data event path", async () => {
  const order = createOpenOrder()
  const runtime = createGraphEventContext({
    order,
  })

  const partial = await applyRecoverySellerProductionGraphEvent({
    event: {
      type: "BUY_PARTIAL_FILL",
      quantity: "2",
      price: "12.3",
    },
    context: runtime.context,
  })

  assert.equal(partial.eventType, "BUY_PARTIAL_FILL")
  assert.equal(runtime.events[0].executionType, "TRADE")
  assert.equal(runtime.events[0].executedOrder.status, "PARTIALLY_FILLED")
  assert.equal(runtime.events[0].executedOrder.executedQuantity.amount, "2")
  assert.equal(runtime.events[0].fill.quantity.amount, "2")
  assert.equal(runtime.appliedFills.length, 1)
  assert.equal(runtime.isQueueDrained(), true)

  const completed = await applyRecoverySellerProductionGraphEvent({
    event: {
      type: "BUY_FILL",
    },
    context: runtime.context,
  })

  assert.equal(completed.eventType, "BUY_FILL")
  assert.equal(runtime.events[1].executedOrder.status, "FILLED")
  assert.equal(runtime.events[1].executedOrder.executedQuantity.amount, "5")
  assert.equal(runtime.events[1].fill.quantity.amount, "3")
  assert.equal(runtime.appliedFills.length, 2)
  assert.equal(runtime.isQueueDrained(), true)
})

test("production graph guards evaluate input profiles and live order status", () => {
  const order = createOpenOrder({
    side: "SELL",
  })
  const runtime = createGraphEventContext({
    order,
  })
  assert.equal(evaluateRecoverySellerProductionGraphGuard({
    guard: {
      type: "input-equals",
      key: "rejectSide",
      value: "BUY",
    },
    input: {
      rejectSide: "BUY",
    },
    context: runtime.context,
  }), true)
  assert.equal(evaluateRecoverySellerProductionGraphGuard({
    guard: {
      type: "order-status",
      side: "SELL",
      status: "OPEN",
    },
    input: {},
    context: runtime.context,
  }), true)
  assert.equal(evaluateRecoverySellerProductionGraphGuard({
    guard: {
      type: "order-status",
      side: "BUY",
      status: "OPEN",
    },
    input: {},
    context: runtime.context,
  }), false)
  assert.equal(evaluateRecoverySellerProductionGraphGuard({
    guard: {
      type: "arbitrary-code",
    },
    input: {},
    context: runtime.context,
  }), false, "Unsupported production graph guards must fail closed without enabling a transition.")
})


test("production graph preserves partial execution quantity through cancellation and expiry reports", async () => {
  const sellRuntime = createGraphEventContext({
    order: createOpenOrder({
      side: "SELL",
    }),
  })
  await applyRecoverySellerProductionGraphEvent({
    event: {
      type: "SELL_PARTIAL_FILL",
      quantity: "2",
      price: "12.3",
    },
    context: sellRuntime.context,
  })
  const canceled = await applyRecoverySellerProductionGraphEvent({
    event: {
      type: "SELL_CANCELED",
    },
    context: sellRuntime.context,
  })
  assert.equal(canceled.executionType, "CANCELED")
  assert.equal(canceled.executedOrder.status, "CANCELED")
  assert.equal(canceled.executedOrder.executedQuantity.amount, "2")
  assert.equal(sellRuntime.events[1].executionType, "CANCELED")

  const buyRuntime = createGraphEventContext({
    order: createOpenOrder(),
  })
  const expired = await applyRecoverySellerProductionGraphEvent({
    event: {
      type: "BUY_EXPIRED",
    },
    context: buyRuntime.context,
  })
  assert.equal(expired.executionType, "EXPIRED")
  assert.equal(expired.executedOrder.status, "EXPIRED")
  assert.equal(expired.executedOrder.executedQuantity.amount, "0")
  assert.equal(buyRuntime.events[0].executionType, "EXPIRED")
})


test("production-config HSR options do not invent third-asset fee settings for ARB, LINEA or ADA", async () => {
  for (const definition of [
    arbProductionConfigScenario,
    lineaProductionConfigScenario,
    adaProductionConfigScenario,
  ]) {
    const options = await createLegacyPositionReducerHarvesterRuntimeOptions({
      definition,
      runId: `missing-third-fee-config-${definition.input.symbol}`,
      input: definition.input,
    })
    const pair = options.appConfig.strategies[StrategyId.LEGACY_POSITION_REDUCER]
      .pairs[definition.input.symbol]

    assert.equal(
      Object.hasOwn(pair, "thirdAssetFeeQuoteValue"),
      false,
      `${definition.input.symbol} HSR production configuration must preserve the operator config's absence of thirdAssetFeeQuoteValue instead of injecting a fixture default.`,
    )
  }
})
