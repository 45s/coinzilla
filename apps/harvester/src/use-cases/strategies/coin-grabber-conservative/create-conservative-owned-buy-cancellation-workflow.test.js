import assert from "node:assert/strict"
import nodeTest from "node:test"
import {
  Asset,
  CanonicalOrder,
  Market,
  Money,
  Quantity,
} from "@coinzilla/entities"
import { createPositionId } from "../../../domain/portfolio/position.js"
import { OrderRegistry } from "../../../domain/orders/order-registry.js"
import { StrategyId } from "../../../domain/strategies/strategy-ids.js"
import {
  createConservativeOrderCancellationCommand,
  createConservativeOwnedBuyCancellationWorkflow,
} from "./create-conservative-owned-buy-cancellation-workflow.js"

const baseAsset = new Asset({
  id: "ada",
  code: "ADA",
})
const quoteAsset = new Asset({
  id: "usdt",
  code: "USDT",
})
const market = new Market({
  venue: "binance",
  symbol: "ADAUSDT",
  baseAsset,
  quoteAsset,
})

function createBuyOrder({ status, updatedAt = 2 }) {
  return new CanonicalOrder({
    clientOrderId: "conservative-owned-buy",
    brokerOrderId: "broker-conservative-owned-buy",
    market,
    side: "BUY",
    type: "LIMIT_MAKER",
    limitPrice: new Money({
      amount: "0.5",
      asset: quoteAsset,
    }),
    originalQuantity: new Quantity({
      amount: "10",
      asset: baseAsset,
    }),
    executedQuantity: new Quantity({
      amount: "0",
      asset: baseAsset,
    }),
    status,
    createdAt: 1,
    acknowledgedAt: 1,
    updatedAt,
    ...(status === "CANCELED" ? {
      completedAt: updatedAt,
    } : {}),
  })
}

function createCancellationHarness({ activeOrder } = {}) {
  const order = activeOrder ?? createBuyOrder({
    status: "OPEN",
  })
  const positionId = createPositionId({
    marketId: market.id,
    strategyId: StrategyId.COIN_GRABBER,
  })
  const registry = new OrderRegistry({
    orders: activeOrder ? [order] : [],
    ownerships: activeOrder ? [{
      clientOrderId: order.clientOrderId,
      strategyId: StrategyId.COIN_GRABBER,
      positionId,
      purpose: "CONSERVATIVE_BUY",
    }] : [],
  })
  const canceledOrder = createBuyOrder({
    status: "CANCELED",
    updatedAt: 3,
  })
  const calls = {
    brokerCancels: [],
    published: [],
    pauses: [],
  }
  const broker = {
    cancelOrder: async ({ order: requestedOrder }) => {
      calls.brokerCancels.push(requestedOrder.clientOrderId)
      return {
        ok: true,
        data: canceledOrder,
      }
    },
    getFills: async () => ({
      ok: true,
      data: [],
    }),
  }
  const dependencies = {
    broker,
    logger: {},
    onOperationalStateCancellationIntent: async () => ({
      ok: true,
      data: {
        durable: true,
      },
    }),
    onOperationalStateCancellationOutcome: async () => ({
      ok: true,
      data: {
        durable: true,
      },
    }),
  }
  const state = {
    registry,
  }
  const context = {
    state,
    broker,
    dependencies,
    ensureCancellationEligible: async () => ({
      ok: true,
    }),
    publishDurableIntent: async () => ({
      ok: true,
      data: {
        durable: true,
      },
    }),
    markCancellationUnknown: async (input) => ({
      ok: false,
      errors: [input.error],
    }),
    markCancellationFailure: async (input) => ({
      ok: false,
      errors: [input.error],
    }),
    publishOrderCancelled: ({ order: publishedOrder }) => {
      calls.published.push(publishedOrder.clientOrderId)
    },
    publishOrderCancelFailed: () => undefined,
    pause: async (input) => {
      calls.pauses.push(input)
    },
  }
  context.cancelOrderWithOperationalState = createConservativeOrderCancellationCommand({
    dependencies,
    state,
  })
  const cancelOwnedBuyOrders = createConservativeOwnedBuyCancellationWorkflow({
    context,
  })
  return {
    calls,
    cancelOwnedBuyOrders,
    order,
    state,
  }
}

nodeTest("cancels only the owned BUY and reconciles its canonical terminal state and fills", async () => {
  const harness = createCancellationHarness({
    activeOrder: createBuyOrder({
      status: "OPEN",
    }),
  })

  const result = await harness.cancelOwnedBuyOrders({
    reason: "OPERATOR_BUY_PAUSE",
    pauseOnFailure: false,
  })

  assert.equal(result.ok, true)
  assert.equal(result.data.canceled, 1)
  assert.equal(result.data.reconciled, 0)
  assert.deepEqual(harness.calls.brokerCancels, ["conservative-owned-buy"])
  assert.deepEqual(harness.calls.published, ["conservative-owned-buy"])
  assert.equal(harness.state.registry.getOrder({
    clientOrderId: harness.order.clientOrderId,
  }).status, "CANCELED")
  assert.deepEqual(harness.calls.pauses, [])
})

nodeTest("does not call the broker when no owned BUY is active", async () => {
  const harness = createCancellationHarness()

  const result = await harness.cancelOwnedBuyOrders({
    reason: "OPERATOR_BUY_PAUSE",
    pauseOnFailure: false,
  })

  assert.equal(result.ok, true)
  assert.equal(result.data.canceled, 0)
  assert.equal(result.data.reconciled, 0)
  assert.deepEqual(harness.calls.brokerCancels, [])
})
