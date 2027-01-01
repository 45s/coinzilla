import { isDeepStrictEqual } from "node:util"
import { multiplyDecimal } from "@coinzilla/utils"
import { createGridRuntime, createGridSettings } from "../../../../src/strategies/grid/index.js"

function createFill({ id, quantity, commission, price }) {
  return {
    id,
    market: {
      baseAsset: { id: "GRID" },
    },
    quantity: { amount: String(quantity) },
    quoteQuantity: {
      amount: multiplyDecimal({
        left: String(price),
        right: String(quantity),
      }),
    },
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

function createGridScenarioSettings({ definition }) {
  return createGridSettings({
    symbol: definition.given.symbol,
    minRangePrice: definition.given.minRangePrice,
    maxRangePrice: definition.given.maxRangePrice,
    levels: definition.given.levels,
    investmentLimit: definition.given.investmentLimit,
    pricePrecision: 5,
    quantityPrecision: 2,
    settingsId: "grid-lifecycle-scenario",
  })
}

function createGridScenarioRuntime({ settings, signal, clock, counters, submissions }) {
  return createGridRuntime({
    settings,
    submitLimitOrder: async (order) => {
      if (signal?.aborted) {
        throw new Error("Scenario worker was cancelled")
      }
      counters.nextOrderId += 1
      const submittedOrder = {
        ...order,
        brokerOrderId: `grid-broker-${counters.nextOrderId}`,
        clientOrderId: `grid-client-${counters.nextOrderId}`,
        status: "NEW",
        symbol: settings.symbol,
      }
      submissions.push(submittedOrder)
      return submittedOrder
    },
    cancelOwnedOrders: async ({ orders }) => {
      counters.cancelCalls += 1
      return {
        ok: true,
        reconciled: true,
        remainingOrders: [],
        unresolvedOrders: [],
        canceledOrderCount: orders.length,
      }
    },
    isTradingReady: () => true,
    now: () => clock.now,
    wait: async () => {},
    logger: {
      info() {},
      warn() {},
      error() {},
    },
  })
}

function createGridScenarioContext({
    definition,
    signal,
  }) {
  const clock = { now: 0 }
  const counters = {
    nextOrderId: 0,
    cancelCalls: 0,
  }
  const submissions = []
  const settings = createGridScenarioSettings({ definition })
  const runtime = createGridScenarioRuntime({
    settings,
    signal,
    clock,
    counters,
    submissions,
  })
  return {
    clock,
    counters,
    runtime,
    settings,
    submissions,
  }
}
async function startGrid({
    context,
    definition,
  }) {
  context.clock.now = 11_000
  await context.runtime.observePrice({
    currentPrice: definition.given.currentPrice,
  })
  return context.submissions.slice(0, 3)
}

async function executePairedFillCycle({ context, definition, initialBuys }) {
  const buyOrder = initialBuys.find((order) => order.price === "14")
  await context.runtime.observeOrder({
    executedOrder: createExecutedOrder(buyOrder),
    fill: createFill({
      id: "grid-buy-fill-1",
      quantity: buyOrder.quantity,
      price: buyOrder.price,
      commission: definition.given.baseCommission,
    }),
  })
  const pairedSellOrder = context.submissions.at(-1)
  await context.runtime.observeOrder({
    executedOrder: createExecutedOrder(pairedSellOrder),
    fill: createFill({
      id: "grid-sell-fill-1",
      quantity: pairedSellOrder.quantity,
      price: pairedSellOrder.price,
      commission: definition.given.baseCommission,
    }),
  })
  return {
    pairedSellOrder,
    pairedBuyOrder: context.submissions.at(-1),
  }
}

function createActualOutput({
  context,
  initialBuys,
  pairedSellOrder,
  pairedBuyOrder,
  shutdown,
}) {
  return {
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
    submittedOrderCount: context.submissions.length,
    shutdown: {
      stopped: shutdown.stopped,
      canceledOrders: shutdown.canceledOrders,
      cancelCalls: context.counters.cancelCalls,
      activeOrdersAfterStop: countActiveOrders(context.runtime),
    },
  }
}

function createAssertion({ actual, expected }) {
  return Object.freeze({
    name: "Farmzilla Grid order placement, paired fills and shutdown match the independent scenario oracle",
    passed: isDeepStrictEqual(actual, expected),
    actual,
    expected,
  })
}

function createScenarioResult({ runId, definition, actual }) {
  const assertion = createAssertion({
    actual,
    expected: definition.then,
  })
  return Object.freeze({
    runId,
    strategyId: "grid",
    scenarioId: definition.id,
    output: actual,
    businessState: actual,
    expected: definition.then,
    assertions: Object.freeze([assertion]),
    passed: assertion.passed,
    trace: Object.freeze([
      Object.freeze({
        id: "grid-start",
        kind: "production-use-case",
        label: "Farmzilla-compatible initial Grid placement",
      }),
      Object.freeze({
        id: "grid-buy-fill",
        kind: "canonical-fill",
        label: "BUY fill creates the paired SELL",
      }),
      Object.freeze({
        id: "grid-sell-fill",
        kind: "canonical-fill",
        label: "SELL fill creates the paired BUY",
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

export async function executeGridLifecycleScenario({
  runId,
  definition,
  signal,
} = {}) {
  if (signal?.aborted) {
    throw new Error("Scenario worker was cancelled")
  }
  const context = createGridScenarioContext({
    definition,
    signal,
  })
  const initialBuys = await startGrid({
    context,
    definition,
  })
  const pairedOrders = await executePairedFillCycle({
    context,
    definition,
    initialBuys,
  })
  const shutdown = await context.runtime.stop()
  const actual = createActualOutput({
    context,
    initialBuys,
    ...pairedOrders,
    shutdown,
  })
  return createScenarioResult({
    runId,
    definition,
    actual,
  })
}
