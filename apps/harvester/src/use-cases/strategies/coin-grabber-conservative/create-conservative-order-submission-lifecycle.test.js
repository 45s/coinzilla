import assert from "node:assert/strict"
import nodeTest from "node:test"
import {
  Asset,
  CanonicalOrder,
  Market,
  Money,
  Quantity,
} from "@coinzilla/entities"
import { OrderRegistry } from "../../../domain/orders/order-registry.js"
import { HARVESTER_EVENT_NAMES } from "../../../application/events/event-names.js"
import { createConservativeOrderSubmissionLifecycle } from "./create-conservative-order-submission-lifecycle.js"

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

function createPendingBuyOrder() {
  return new CanonicalOrder({
    clientOrderId: "conservative-pending-buy",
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
    status: "PENDING",
    createdAt: 1,
  })
}

function createState() {
  return {
    registry: OrderRegistry.empty(),
    completedRecoverySellSymbols: new Set(),
    completedRecoverySellOrdersBySymbol: new Map(),
    deferredEvaluations: new Set(),
  }
}

function createLifecycle({ state = createState(), publishDurableIntent, pause } = {}) {
  return createConservativeOrderSubmissionLifecycle({
    state,
    publishDurableIntent: publishDurableIntent ?? (async () => ({
      ok: true,
      data: {
        durable: true,
      },
    })),
    pause: pause ?? (async () => undefined),
    eventPublisher: {},
    reconcileFilledAcknowledgement: async () => ({
      ok: true,
    }),
    logger: {},
    pairs: {
      ADAUSDT: {
        enabled: true,
      },
    },
    getCurrentMarketMetadata: () => undefined,
    refreshMarketMetadata: async () => undefined,
  })
}

nodeTest("registers pending BUY ownership only after the durable submission intent is accepted", async () => {
  const state = createState()
  const calls = []
  const lifecycle = createLifecycle({
    state,
    publishDurableIntent: async (input) => {
      calls.push(input)
      return {
        ok: true,
        data: {
          durable: true,
        },
      }
    },
  })
  const order = createPendingBuyOrder()

  const result = await lifecycle.onPendingOrder({
    order,
    purpose: "CONSERVATIVE_BUY",
  })

  assert.ok(result.ownership.positionId)
  assert.equal(result.ownership.purpose, "CONSERVATIVE_BUY")
  assert.equal(state.registry.getOrder({
    clientOrderId: order.clientOrderId,
  }).status, "PENDING")
  assert.equal(calls.length, 1)
  assert.equal(calls[0].eventName, HARVESTER_EVENT_NAMES.ORDER_SUBMISSION_REQUESTED)
})

nodeTest("removes pending registration and pauses when durable submission intent is rejected", async () => {
  const state = createState()
  const durableError = new Error("journal write failed")
  const pauses = []
  const lifecycle = createLifecycle({
    state,
    publishDurableIntent: async () => ({
      ok: false,
      errors: [durableError],
    }),
    pause: async (input) => {
      pauses.push(input)
    },
  })
  const order = createPendingBuyOrder()

  await assert.rejects(
    lifecycle.onPendingOrder({
      order,
      purpose: "CONSERVATIVE_BUY",
    }),
    (error) => error === durableError,
  )

  assert.equal(state.registry.getOrder({
    clientOrderId: order.clientOrderId,
  }), undefined)
  assert.equal(pauses[0].symbol, "ADAUSDT")
  assert.equal(pauses[0].reason, "ORDER_INTENT_NOT_DURABLE")
  assert.equal(pauses[0].error, durableError)
})

nodeTest("records a deferred market evaluation without inventing a pending-order event", async () => {
  const state = createState()
  const lifecycle = createLifecycle({
    state,
  })

  await lifecycle.onSubmissionDeferred({
    order: createPendingBuyOrder(),
    registered: false,
    purpose: "CONSERVATIVE_BUY",
    reason: "MARKET_PRICE_STALE",
  })

  assert.equal(state.deferredEvaluations.has("ADAUSDT"), true)
  assert.equal(state.registry.orders.length, 0)
})

nodeTest("pauses the affected market when strategy order validation fails", async () => {
  const pauses = []
  const lifecycle = createLifecycle({
    pause: async (input) => {
      pauses.push(input)
    },
  })
  const error = new Error("invalid conservative order")

  await lifecycle.onOrderValidationFailure({
    order: createPendingBuyOrder(),
    error,
  })

  assert.equal(pauses.length, 1)
  assert.equal(pauses[0].symbol, "ADAUSDT")
  assert.equal(pauses[0].reason, "STRATEGY_ORDER_VALIDATION_FAILED")
  assert.equal(pauses[0].error, error)
})
