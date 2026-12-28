import assert from "node:assert/strict"
import test from "node:test"
import {
  Asset,
  CanonicalOrder,
  Market,
  Money,
  Quantity,
} from "@coinzilla/entities"
import { StrategyId } from "../../src/shared/domain/strategy-ids.js"
import { CONSERVATIVE_DURABLE_INTENT_ERROR_CODES } from "../../src/strategies/coin-grabber/conservative/use-cases/durable-intent-publication-error.js"
import { createConservativeOwnedBuyCancellationWorkflow } from "../../src/strategies/coin-grabber/conservative/use-cases/create-owned-buy-cancellation-workflow.js"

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

function createOrder({ status, updatedAt }) {
  return new CanonicalOrder({
    clientOrderId: "owned-buy",
    brokerOrderId: "broker-owned-buy",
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

function createRegistryWithFinalReadFailure({ originalOrder, canceledOrder, registryError }) {
  let registryReads = 0
  const registry = {
    orders: [originalOrder],
    getOwnership: () => ({
      strategyId: StrategyId.COIN_GRABBER,
    }),
    getActiveOrders: () => [originalOrder],
    getOrder: () => {
      registryReads += 1
      if (registryReads === 3) {
        throw registryError
      }
      return registryReads === 1 ? originalOrder : canceledOrder
    },
    applyUpdate: () => ({
      registry,
      unknown: false,
    }),
  }
  return registry
}

function createMutableRegistry({ order }) {
  let currentOrder = order
  const registry = {
    get orders() {
      return [currentOrder]
    },
    getOwnership: () => ({
      strategyId: StrategyId.COIN_GRABBER,
    }),
    getActiveOrders: () => [currentOrder],
    getOrder: () => currentOrder,
    applyUpdate: ({ order: nextOrder }) => {
      currentOrder = nextOrder
      return {
        registry,
        unknown: false,
      }
    },
  }
  return registry
}

function createCancellationContext({ registry, canceledOrder, published, overrides = {} }) {
  return {
    state: {
      registry,
      strategySafetyPauseCancellationInProgress: new Set(),
      strategySafetyPauseStatuses: new Map(),
      paused: new Set(),
      durablePausedMarkets: new Set(),
    },
    broker: {
      getFills: async () => ({
        ok: true,
        data: [],
      }),
    },
    ensureCancellationEligible: async () => ({
      ok: true,
    }),
    publishDurableIntent: async () => ({
      ok: true,
      data: {
        durable: true,
      },
    }),
    cancelOrderWithOperationalState: async () => ({
      ok: true,
      data: canceledOrder,
    }),
    markCancellationUnknown: async ({ error }) => ({
      ok: false,
      errors: [error],
    }),
    markCancellationFailure: async ({ error }) => ({
      ok: false,
      errors: [error],
    }),
    publishOrderCancelled: ({ order }) => {
      published.push(order.clientOrderId)
    },
    publishOrderCancelFailed: () => undefined,
    pause: async () => ({
      ok: true,
    }),
    ...overrides,
  }
}

test("fails closed when the final owned-order registry read throws after broker cancellation", async () => {
  const originalOrder = createOrder({
    status: "OPEN",
    updatedAt: 2,
  })
  const canceledOrder = createOrder({
    status: "CANCELED",
    updatedAt: 3,
  })
  const registryError = new Error("final order registry read failed")
  const registry = createRegistryWithFinalReadFailure({
    originalOrder,
    canceledOrder,
    registryError,
  })
  const published = []
  const context = createCancellationContext({
    registry,
    canceledOrder,
    published,
  })
  const cancelOwnedBuyOrders = createConservativeOwnedBuyCancellationWorkflow({
    context,
  })

  const result = await cancelOwnedBuyOrders({
    reason: "PROCESS_SHUTDOWN",
    pauseOnFailure: false,
  })

  assert.equal(result.ok, false)
  assert.equal(result.errors[0].cause, registryError)
  assert.equal(
    result.errors[0].code,
    "HARVESTER_CONSERVATIVE_DURABLE_INTENT_REGISTRY_RECONCILIATION_FAILED",
  )
  assert.equal(
    result.reasonCode,
    "SHUTDOWN_BUY_CANCELLATION_REGISTRY_RECONCILIATION_FAILED",
  )
  assert.deepEqual(published, ["owned-buy"])
})


test("returns a typed preparation failure when cancellation eligibility throws", async () => {
  const originalOrder = createOrder({
    status: "OPEN",
    updatedAt: 2,
  })
  const canceledOrder = createOrder({
    status: "CANCELED",
    updatedAt: 3,
  })
  const registryError = new Error("cancellation eligibility read failed")
  const context = createCancellationContext({
    registry: createMutableRegistry({ order: originalOrder }),
    canceledOrder,
    published: [],
    overrides: {
      ensureCancellationEligible: async () => { throw registryError },
    },
  })
  const workflow = createConservativeOwnedBuyCancellationWorkflow({ context })

  const result = await workflow({
    reason: "PROCESS_SHUTDOWN",
    pauseOnFailure: false,
  })

  assert.equal(result.ok, false)
  assert.equal(result.errors[0].cause, registryError)
  assert.equal(result.reasonCode, "SHUTDOWN_BUY_CANCELLATION_PREPARATION_FAILED")
})

test("returns a typed broker-outcome failure when unknown-state persistence throws", async () => {
  const originalOrder = createOrder({
    status: "OPEN",
    updatedAt: 2,
  })
  const canceledOrder = createOrder({
    status: "CANCELED",
    updatedAt: 3,
  })
  const brokerError = new Error("broker cancellation transport failed")
  const outcomeError = new Error("unknown cancellation state could not be persisted")
  const context = createCancellationContext({
    registry: createMutableRegistry({ order: originalOrder }),
    canceledOrder,
    published: [],
    overrides: {
      cancelOrderWithOperationalState: async () => { throw brokerError },
      markCancellationUnknown: async () => { throw outcomeError },
    },
  })
  const workflow = createConservativeOwnedBuyCancellationWorkflow({ context })

  const result = await workflow({
    reason: "PROCESS_SHUTDOWN",
    pauseOnFailure: false,
  })

  assert.equal(result.ok, false)
  assert.equal(result.errors[0].cause, outcomeError)
  assert.equal(result.reasonCode, "SHUTDOWN_BUY_CANCELLATION_OUTCOME_UNCONFIRMED")
})

test("returns a typed reconciliation failure when cancellation publication throws", async () => {
  const originalOrder = createOrder({
    status: "OPEN",
    updatedAt: 2,
  })
  const canceledOrder = createOrder({
    status: "CANCELED",
    updatedAt: 3,
  })
  const publicationError = new Error("cancellation publication failed")
  const context = createCancellationContext({
    registry: createMutableRegistry({ order: originalOrder }),
    canceledOrder,
    published: [],
    overrides: {
      publishOrderCancelled: () => { throw publicationError },
    },
  })
  const workflow = createConservativeOwnedBuyCancellationWorkflow({ context })

  const result = await workflow({
    reason: "PROCESS_SHUTDOWN",
    pauseOnFailure: false,
  })

  assert.equal(result.ok, false)
  assert.equal(result.errors[0].cause, publicationError)
  assert.equal(result.reasonCode, "SHUTDOWN_BUY_CANCELLATION_RECONCILIATION_FAILED")
})

test("creates a typed cancellation failure when eligibility returns no structured errors", async () => {
  const originalOrder = createOrder({
    status: "OPEN",
    updatedAt: 2,
  })
  const canceledOrder = createOrder({
    status: "CANCELED",
    updatedAt: 3,
  })
  const context = createCancellationContext({
    registry: createMutableRegistry({ order: originalOrder }),
    canceledOrder,
    published: [],
    overrides: {
      ensureCancellationEligible: async () => ({
        ok: false,
        errors: [],
      }),
    },
  })
  const workflow = createConservativeOwnedBuyCancellationWorkflow({ context })

  const result = await workflow({
    reason: "PROCESS_SHUTDOWN",
    pauseOnFailure: false,
  })

  assert.equal(result.ok, false)
  assert.equal(
    result.errors[0].code,
    CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.BROKER_CANCELLATION_OUTCOME_UNCONFIRMED,
  )
  assert.equal(result.reasonCode, "SHUTDOWN_BUY_CANCELLATION_INELIGIBLE")
})

test("preserves an already typed safety-pause failure from the pause callback", async () => {
  const originalOrder = createOrder({
    status: "OPEN",
    updatedAt: 2,
  })
  const canceledOrder = createOrder({
    status: "CANCELED",
    updatedAt: 3,
  })
  const eligibilityError = new Error("cancellation eligibility was not proven")
  const pauseError = Object.assign(
    new Error("safety-pause fact was not durable"),
    {
      code: CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.SAFETY_PAUSE_FACT_NOT_DURABLE,
    },
  )
  const context = createCancellationContext({
    registry: createMutableRegistry({ order: originalOrder }),
    canceledOrder,
    published: [],
    overrides: {
      ensureCancellationEligible: async () => ({
        ok: false,
        errors: [eligibilityError],
      }),
      pause: async () => ({
        ok: false,
        errors: [pauseError],
      }),
    },
  })
  const workflow = createConservativeOwnedBuyCancellationWorkflow({ context })

  const result = await workflow({
    reason: "PROCESS_SHUTDOWN",
    pauseOnFailure: true,
  })

  assert.equal(result.ok, false)
  assert.equal(result.errors[0], eligibilityError)
  assert.equal(result.errors[1], pauseError)
})
