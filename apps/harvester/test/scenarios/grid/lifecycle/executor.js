import { isDeepStrictEqual } from "node:util"
import { createGridRuntime, createGridSettings } from "../../../../src/strategies/grid/index.js"

function createFill({ id, quantity, commission }) {
  return {
    id,
    market: {
      baseAsset: { id: "GRID" },
    },
    quantity: { amount: String(quantity) },
    commissions: [{
      amount: {
        asset: { id: "GRID" },
        amount: String(commission),
      },
    }],
    commissionStatus: "COMPLETE",
  }
}

function createExecutedOrder(order) {
  return {
    symbol: order.symbol,
    status: "FILLED",
    side: order.side,
    orderId: order.brokerOrderId,
    clientOrderId: order.clientOrderId,
    executedQuantity: { amount: String(order.quantity) },
  }
}

function countActiveOrders(runtime) {
  let count = 0
  for (const level of runtime.getSnapshot().levels.values()) {
    count += level.orders.length
  }
  return count
}

function createAssertion({ actual, expected }) {
  return Object.freeze({
    name: "Farmzilla Grid order placement, paired fills and shutdown match the independent scenario oracle",
    passed: isDeepStrictEqual(actual, expected),
    actual,
    expected,
  })
}

export async function executeGridLifecycleScenario({
  runId,
  definition,
  signal,
} = {}) {
  if (signal?.aborted) {
    throw new Error("Scenario worker was cancelled")
  }
  let now = 0
  let nextOrderId = 0
  let cancelCalls = 0
  const submissions = []
  const settings = createGridSettings({
    symbol: definition.given.symbol,
    minRangePrice: definition.given.minRangePrice,
    maxRangePrice: definition.given.maxRangePrice,
    levels: definition.given.levels,
    amount: definition.given.amount,
    makerFee: 0.001,
    takerFee: 0.001,
    precision: 5,
    sizePrecision: 2,
    settingsId: "grid-lifecycle-scenario",
  })
  const runtime = createGridRuntime({
    settings,
    submitLimitOrder: async (order) => {
      if (signal?.aborted) {
        throw new Error("Scenario worker was cancelled")
      }
      nextOrderId += 1
      const submittedOrder = {
        ...order,
        brokerOrderId: `grid-broker-${nextOrderId}`,
        clientOrderId: `grid-client-${nextOrderId}`,
        status: "NEW",
        symbol: settings.symbol,
      }
      submissions.push(submittedOrder)
      return submittedOrder
    },
    cancelOwnedOrders: async ({ orders }) => {
      cancelCalls += 1
      return {
        ok: true,
        reconciled: true,
        remainingOrders: [],
        unresolvedOrders: [],
        canceledOrderCount: orders.length,
      }
    },
    isTradingReady: () => true,
    now: () => now,
    wait: async () => {},
    logger: {
      info() {},
      warn() {},
      error() {},
    },
  })

  now = 11_000
  await runtime.observePrice({ currentPrice: definition.given.currentPrice })
  const initialBuys = submissions.slice(0, 3)
  const buyOrder = initialBuys.find((order) => order.price === 14)
  await runtime.observeOrder({
    executedOrder: createExecutedOrder(buyOrder),
    fill: createFill({
      id: "grid-buy-fill-1",
      quantity: buyOrder.quantity,
      commission: definition.given.baseCommission,
    }),
  })
  const pairedSellOrder = submissions.at(-1)
  await runtime.observeOrder({
    executedOrder: createExecutedOrder(pairedSellOrder),
    fill: createFill({
      id: "grid-sell-fill-1",
      quantity: pairedSellOrder.quantity,
      commission: definition.given.baseCommission,
    }),
  })
  const pairedBuyOrder = submissions.at(-1)
  const shutdown = await runtime.stop()
  const actual = {
    initialBuyPrices: initialBuys.map((order) => order.price),
    pairedSell: {
      side: pairedSellOrder.side,
      price: pairedSellOrder.price,
      quantity: pairedSellOrder.quantity,
    },
    pairedBuy: {
      side: pairedBuyOrder.side,
      price: pairedBuyOrder.price,
      quantity: pairedBuyOrder.quantity,
    },
    submittedOrderCount: submissions.length,
    shutdown: {
      stopped: shutdown.stopped,
      canceledOrders: shutdown.canceledOrders,
      cancelCalls,
      activeOrdersAfterStop: countActiveOrders(runtime),
    },
  }
  const expected = definition.then
  const assertion = createAssertion({ actual, expected })
  return Object.freeze({
    runId,
    strategyId: "grid",
    scenarioId: definition.id,
    output: actual,
    businessState: actual,
    expected,
    assertions: Object.freeze([assertion]),
    passed: assertion.passed,
    trace: Object.freeze([
      Object.freeze({
        id: "grid-start",
        kind: "production-use-case",
        label: "Farmzilla-compatible initial Grid placement",
        outputs: initialBuys,
      }),
      Object.freeze({
        id: "grid-buy-fill",
        kind: "canonical-fill",
        label: "BUY fill creates the paired SELL",
        outputs: pairedSellOrder,
      }),
      Object.freeze({
        id: "grid-sell-fill",
        kind: "canonical-fill",
        label: "SELL fill creates the paired BUY",
        outputs: pairedBuyOrder,
      }),
      Object.freeze({
        id: "grid-shutdown",
        kind: "shutdown-reconciliation",
        label: "Grid shutdown cancels and reconciles remaining owned orders",
        outputs: actual.shutdown,
      }),
    ]),
    diagnostics: Object.freeze([]),
    source: "production-grid-runtime",
  })
}
