import assert from "node:assert/strict"
import nodeTest from "node:test"
import {
  Asset,
  CanonicalOrder,
  Market,
  Money,
  Quantity,
} from "@coinzilla/entities"
import { createPositionId } from "../../../../domain/portfolio/position.js"
import { OrderRegistry } from "../../../../domain/orders/order-registry.js"
import { StrategyId } from "../../../../shared/domain/strategy-ids.js"
import {
  CONSERVATIVE_DURABLE_INTENT_ERROR_CODES,
  createConservativeDurableIntentPublicationError,
} from "./durable-intent-publication-error.js"
import {
  createConservativeOrderCancellationCommand,
  createConservativeOwnedBuyCancellationWorkflow,
} from "./create-owned-buy-cancellation-workflow.js"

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

function createRegistry({ order, positionId, active }) {
  return new OrderRegistry({
    orders: active ? [order] : [],
    ownerships: active ? [{
      clientOrderId: order.clientOrderId,
      strategyId: StrategyId.COIN_GRABBER,
      positionId,
      purpose: "CONSERVATIVE_BUY",
    }] : [],
  })
}

function createBroker({ calls, canceledOrder }) {
  return {
    cancelOrder: async ({ order }) => {
      calls.brokerCancels.push(order.clientOrderId)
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
}

function createDependencies({ broker }) {
  return {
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
}

function createCancellationContext({ state, broker, dependencies, calls }) {
  return {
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
    publishOrderCancelled: ({ order }) => {
      calls.published.push(order.clientOrderId)
    },
    publishOrderCancelFailed: () => undefined,
    pause: async (input) => {
      calls.pauses.push(input)
    },
  }
}

function createCancellationState({ order, positionId, active }) {
  return {
    registry: createRegistry({
      order,
      positionId,
      active,
    }),
    strategySafetyPauseCancellationInProgress: new Set(),
    strategySafetyPauseStatuses: new Map(),
    paused: new Set(),
    durablePausedMarkets: new Set(),
  }
}

function createCancellationRuntime({
  active,
  brokerOverrides,
  dependencyOverrides,
  contextOverrides,
} = {}) {
  const order = createBuyOrder({
    status: "OPEN",
  })
  const positionId = createPositionId({
    marketId: market.id,
    strategyId: StrategyId.COIN_GRABBER,
  })
  const state = createCancellationState({
    order,
    positionId,
    active,
  })
  const calls = {
    brokerCancels: [],
    published: [],
    pauses: [],
  }
  const canceledOrder = createBuyOrder({
    status: "CANCELED",
    updatedAt: 3,
  })
  const broker = {
    ...createBroker({
      calls,
      canceledOrder,
    }),
    ...brokerOverrides,
  }
  const dependencies = {
    ...createDependencies({
      broker,
    }),
    ...dependencyOverrides,
    broker,
  }
  const context = {
    ...createCancellationContext({
      state,
      broker,
      dependencies,
      calls,
    }),
    ...contextOverrides,
  }
  return {
    calls,
    order,
    state,
    dependencies,
    context,
  }
}

function createCancellationHarness(options = {}) {
  const runtime = createCancellationRuntime(options)
  runtime.context.cancelOrderWithOperationalState = createConservativeOrderCancellationCommand({
    dependencies: runtime.dependencies,
    state: runtime.state,
  })
  return {
    ...runtime,
    cancelOwnedBuyOrders: createConservativeOwnedBuyCancellationWorkflow({
      context: runtime.context,
    }),
  }
}

nodeTest("cancels only the owned BUY and reconciles its canonical terminal state and fills", async () => {
  const harness = createCancellationHarness({
    active: true,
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

nodeTest("allows the Journal-backed cancellation path when Operational State is not configured", async () => {
  const harness = createCancellationHarness({
    active: true,
    dependencyOverrides: {
      requireOperationalStateCancellationDurability: false,
      onOperationalStateCancellationIntent: undefined,
      onOperationalStateCancellationOutcome: undefined,
    },
  })

  const result = await harness.cancelOwnedBuyOrders({
    reason: "PROCESS_SHUTDOWN",
    pauseOnFailure: false,
  })

  assert.equal(result.ok, true)
  assert.deepEqual(harness.calls.brokerCancels, ["conservative-owned-buy"])
  assert.deepEqual(harness.calls.published, ["conservative-owned-buy"])
})

nodeTest("does not send cancellation when durable operational intent fails", async () => {
  const cause = new Error("durable cancellation intent unavailable")
  const logs = []
  const harness = createCancellationHarness({
    active: true,
    dependencyOverrides: {
      logger: { error: (record) => logs.push(record) },
      onOperationalStateCancellationIntent: async () => ({
        ok: false,
        errors: [cause],
      }),
    },
  })

  const result = await harness.cancelOwnedBuyOrders({
    pauseOnFailure: false,
  })

  assert.equal(result.ok, false, "A missing durable Operational State intent must block broker cancellation.")
  assert.equal(result.errors[0].name, "ConservativeDurableIntentPublicationError", "The Operational State failure must use an owner-specific custom error.")
  assert.equal(result.errors[0].code, "HARVESTER_CONSERVATIVE_DURABLE_INTENT_OPERATIONAL_STATE_INTENT_NOT_DURABLE", "The failure must expose its stable persistence code.")
  assert.equal(result.errors[0].cause, cause, "The original Operational State failure must remain the native cause.")
  assert.equal(result.reasonCode, "SHUTDOWN_BUY_CANCEL_INTENT_NOT_DURABLE", "The shutdown decision must expose its stable workflow reason.")
  assert.match(result.explanation, /^REASON: /, "The shutdown decision must explain why broker cancellation was blocked.")
  assert.deepEqual(harness.calls.brokerCancels, [], "The broker cancellation API must not run before durable intent acknowledgement.")
  assert.deepEqual(harness.calls.published, [], "No cancellation event may be published after the failed durable intent.")
  assert.equal(logs.length, 1, "The owning cancellation boundary must log one structured failure.")
  assert.equal(logs[0].component, "ConservativeOrderCancellationWorkflow", "The diagnostic must identify the owning component.")
  assert.equal(logs[0].operation, "persist-operational-state-cancellation-intent", "The diagnostic must identify the failed operation.")
  assert.equal(logs[0].reasonCode, "SHUTDOWN_BUY_CANCEL_INTENT_NOT_DURABLE", "The diagnostic must retain the shutdown decision reason.")
})

nodeTest("fails closed when durable cancellation outcome cannot be recorded", async () => {
  const cause = new Error("durable cancellation outcome unavailable")
  const harness = createCancellationHarness({
    active: true,
    dependencyOverrides: {
      onOperationalStateCancellationOutcome: async () => ({
        ok: false,
        errors: [cause],
      }),
    },
  })

  const result = await harness.cancelOwnedBuyOrders({
    reason: "OPERATOR_BUY_PAUSE",
    pauseOnFailure: false,
  })

  assert.equal(result.ok, false, "An unrecorded cancellation outcome must remain unknown.")
  assert.equal(result.errors[0].name, "ConservativeDurableIntentPublicationError", "The outcome persistence failure must use an owner-specific custom error.")
  assert.equal(result.errors[0].code, "HARVESTER_CONSERVATIVE_DURABLE_INTENT_OPERATIONAL_STATE_OUTCOME_NOT_DURABLE", "The outcome failure must expose its stable code.")
  assert.equal(result.errors[0].cause, cause, "The original Operational State failure must remain the native cause.")
  assert.equal(result.reasonCode, "OPERATOR_BUY_PAUSE_BUY_CANCEL_OUTCOME_NOT_DURABLE", "The outcome failure must expose its workflow decision reason.")
  assert.deepEqual(harness.calls.brokerCancels, ["conservative-owned-buy"], "The broker request may have occurred before the outcome write failed.")
  assert.deepEqual(harness.calls.published, [], "No terminal cancellation event may be published without durable outcome acknowledgement.")
})

nodeTest("pauses the market when broker fill history cannot be reconciled", async () => {
  const error = new Error("broker fill history unavailable")
  const harness = createCancellationHarness({
    active: true,
    brokerOverrides: {
      getFills: async () => ({
        ok: false,
        errors: [error],
      }),
    },
  })

  const result = await harness.cancelOwnedBuyOrders({
    reason: "OPERATOR_BUY_PAUSE",
  })

  assert.equal(result.ok, false)
  assert.equal(result.errors[0].cause, error)
  assert.equal(result.errors[0].code, "HARVESTER_CONSERVATIVE_BUY_FILL_HISTORY_RECONCILIATION_FAILED")
  assert.equal(harness.calls.pauses.length, 1)
  assert.equal(harness.calls.pauses[0].reason, "OPERATOR_BUY_PAUSE_BUY_FILL_RECONCILIATION_FAILED")
  assert.equal(harness.state.registry.getOrder({
    clientOrderId: harness.order.clientOrderId,
  }).status, "CANCELED")
  assert.deepEqual(harness.calls.published, [])
})

nodeTest("supports strategy-scoped cancellation and the default shutdown reason", async () => {
  const harness = createCancellationHarness()

  const result = await harness.cancelOwnedBuyOrders({
    strategyId: StrategyId.COIN_GRABBER,
  })

  assert.equal(result.ok, true)
  assert.equal(result.data.canceled, 0)
  assert.deepEqual(harness.calls.brokerCancels, [])
})

nodeTest("keeps the broker pause boundary active while durable status is CANCELLING", async () => {
  const harness = createCancellationHarness({ active: true })
  harness.state.strategySafetyPauseStatuses.set("ADAUSDT", Object.freeze({
    symbol: "ADAUSDT",
    reason: "STRATEGY_EVALUATION_FAILED",
    status: "CANCELLING",
    pauseFactPersisted: true,
    pauseEventPublished: true,
  }))

  const result = await harness.cancelOwnedBuyOrders({
    reason: "OPERATOR_BUY_PAUSE",
    pauseOnFailure: false,
  })

  assert.equal(result.ok, true)
  assert.deepEqual(harness.calls.brokerCancels, ["conservative-owned-buy"])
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


nodeTest("does not raise a second safety pause when the caller owns pause finalization", async () => {
  const error = new Error("broker fill history unavailable")
  const harness = createCancellationHarness({
    active: true,
    brokerOverrides: {
      getFills: async () => ({
        ok: false,
        errors: [error],
      }),
    },
  })

  harness.state.strategySafetyPauseCancellationInProgress.add("ADAUSDT")
  harness.state.strategySafetyPauseStatuses.set("ADAUSDT", Object.freeze({
    symbol: "ADAUSDT",
    reason: "STRATEGY_EVALUATION_FAILED",
    status: "CANCELLING",
    pauseFactPersisted: true,
    pauseEventPublished: true,
  }))
  const result = await harness.cancelOwnedBuyOrders({
    reason: "STRATEGY_SAFETY_PAUSE",
    pauseOnFailure: false,
  })

  assert.equal(result.ok, false, "failed broker fill-history reconciliation must remain a failed cancellation result")
  assert.deepEqual(harness.calls.pauses, [], "the safety-pause caller owns the single pause finalization")
  assert.deepEqual(harness.calls.brokerCancels, ["conservative-owned-buy"], "the owned BUY is canceled only once")
})

nodeTest("blocks shutdown BUY cancellation when Journal intent is not durable and exposes the exact reason", async () => {
  const cause = new Error("Journal serialization failed")
  const reasonCode = "SHUTDOWN_BUY_CANCEL_INTENT_NOT_DURABLE"
  const explanation = "REASON: The Journal did not confirm the shutdown cancellation intent; broker cancellation was not attempted."
  const error = createConservativeDurableIntentPublicationError({
    code: CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.JOURNAL_FLUSH_FAILED,
    message: explanation,
    explanation,
    reasonCode,
    context: {
      eventName: "harvester.order_cancellation_requested",
      symbol: "ADAUSDT",
      side: "BUY",
      clientOrderId: "conservative-owned-buy",
    },
    cause,
  })
  const harness = createCancellationHarness({
    active: true,
    contextOverrides: {
      publishDurableIntent: async () => ({
        ok: false,
        errors: [error],
      }),
    },
  })

  const result = await harness.cancelOwnedBuyOrders({
    reason: "PROCESS_SHUTDOWN",
    pauseOnFailure: true,
  })

  assert.equal(result.ok, false, "A shutdown cancellation without durable Journal intent must remain blocked.")
  assert.equal(result.errors[0], error, "The shutdown workflow must preserve the exact typed Journal-intent failure.")
  assert.equal(result.reasonCode, reasonCode, "The failed shutdown decision must expose its stable workflow reason.")
  assert.equal(result.pauseReason, reasonCode, "The market pause must use the same stable shutdown decision reason.")
  assert.equal(result.explanation, explanation, "The failed shutdown decision must explain why broker cancellation was not attempted.")
  assert.equal(result.errors[0].cause, cause, "The Journal serialization failure must remain available as the nested cause.")
  assert.deepEqual(harness.calls.brokerCancels, [], "The broker cancellation API must never be called before durable intent acknowledgement.")
  assert.equal(harness.calls.pauses.length, 1, "The blocked shutdown cancellation must raise one owning strategy pause.")
  assert.equal(harness.calls.pauses[0].reasonCode, reasonCode, "The pause must preserve the exact shutdown decision reason.")
  assert.equal(harness.calls.pauses[0].explanation, explanation, "The pause diagnostic must explain the fail-closed decision.")
})

nodeTest("blocks shutdown BUY cancellation when the strategy safety-pause fact is not durable", async () => {
  const harness = createCancellationHarness({ active: true })
  harness.state.strategySafetyPauseCancellationInProgress.add("ADAUSDT")
  harness.state.strategySafetyPauseStatuses.set("ADAUSDT", Object.freeze({
    symbol: "ADAUSDT",
    reason: "STRATEGY_EVALUATION_FAILED",
    status: "CANCELLING",
    pauseFactPersisted: false,
    pauseEventPublished: false,
  }))

  const result = await harness.cancelOwnedBuyOrders({
    reason: "STRATEGY_SAFETY_PAUSE",
    pauseOnFailure: false,
  })

  assert.equal(result.ok, false, "A cancellation must remain blocked until the safety-pause fact is durable.")
  assert.equal(result.errors[0].code, "HARVESTER_CONSERVATIVE_DURABLE_INTENT_SAFETY_PAUSE_FACT_NOT_DURABLE", "The missing safety fact must expose its stable error code.")
  assert.equal(result.reasonCode, "STRATEGY_SAFETY_PAUSE_BUY_CANCEL_SAFETY_PAUSE_NOT_DURABLE", "The decision must expose its stable workflow reason.")
  assert.match(result.explanation, /^REASON: /, "The decision must explain why cancellation was blocked.")
  assert.deepEqual(harness.calls.brokerCancels, [], "The broker cancellation API must not run without a durable safety-pause fact.")
})

nodeTest("blocks shutdown BUY cancellation when the safety-pause event publisher is unavailable", async () => {
  const harness = createCancellationHarness({ active: true })
  harness.state.strategySafetyPauseCancellationInProgress.add("ADAUSDT")
  harness.state.strategySafetyPauseStatuses.set("ADAUSDT", Object.freeze({
    symbol: "ADAUSDT",
    reason: "STRATEGY_EVALUATION_FAILED",
    status: "CANCELLING",
    pauseFactPersisted: true,
    pauseEventPublished: false,
  }))

  const result = await harness.cancelOwnedBuyOrders({
    reason: "STRATEGY_SAFETY_PAUSE",
    pauseOnFailure: false,
  })

  assert.equal(result.ok, false, "A cancellation must remain blocked until the required safety-pause event is acknowledged.")
  assert.equal(result.errors[0].code, "HARVESTER_CONSERVATIVE_DURABLE_INTENT_SAFETY_PAUSE_EVENT_PUBLISHER_UNAVAILABLE", "The missing publisher must expose its stable error code.")
  assert.equal(result.reasonCode, "STRATEGY_SAFETY_PAUSE_BUY_CANCEL_SAFETY_PAUSE_EVENT_NOT_PUBLISHED", "The decision must expose its stable workflow reason.")
  assert.match(result.explanation, /^REASON: /, "The decision must explain why cancellation was blocked.")
  assert.deepEqual(harness.calls.brokerCancels, [], "The broker cancellation API must not run without the safety-pause event.")
})

nodeTest("preserves the thrown Operational State intent error as a typed cause", async () => {
  const cause = new Error("Operational State intent write threw")
  const harness = createCancellationHarness({
    active: true,
    dependencyOverrides: {
      onOperationalStateCancellationIntent: async () => { throw cause },
    },
  })

  const result = await harness.cancelOwnedBuyOrders({
    reason: "PROCESS_SHUTDOWN",
    pauseOnFailure: false,
  })

  assert.equal(result.ok, false, "A thrown durable intent write must block shutdown cancellation.")
  assert.equal(result.errors[0].code, "HARVESTER_CONSERVATIVE_DURABLE_INTENT_OPERATIONAL_STATE_INTENT_PERSISTENCE_FAILED", "A thrown write must expose its stable error code.")
  assert.equal(result.errors[0].cause, cause, "The thrown Operational State error must remain the native cause.")
  assert.equal(result.reasonCode, "SHUTDOWN_BUY_CANCEL_INTENT_NOT_DURABLE", "The failure must retain the shutdown decision reason.")
  assert.deepEqual(harness.calls.brokerCancels, [], "The broker must not be called after a thrown intent write.")
})

nodeTest("blocks cancellation when the strategy safety-pause event publisher throws", async () => {
  const cause = new Error("strategy pause event publisher threw")
  const harness = createCancellationHarness({
    active: true,
    dependencyOverrides: {
      eventPublisher: {
        publish: async () => { throw cause },
      },
    },
  })
  harness.state.strategySafetyPauseCancellationInProgress.add("ADAUSDT")
  harness.state.strategySafetyPauseStatuses.set("ADAUSDT", Object.freeze({
    symbol: "ADAUSDT",
    reason: "STRATEGY_EVALUATION_FAILED",
    status: "CANCELLING",
    pauseFactPersisted: true,
    pauseEventPublished: false,
  }))

  const result = await harness.cancelOwnedBuyOrders({
    reason: "STRATEGY_SAFETY_PAUSE",
    pauseOnFailure: false,
  })

  assert.equal(result.ok, false, "A failed safety-pause event publication must block broker cancellation.")
  assert.equal(result.errors[0].code, "HARVESTER_CONSERVATIVE_DURABLE_INTENT_SAFETY_PAUSE_EVENT_PUBLICATION_FAILED", "A thrown pause publication must expose its stable code.")
  assert.equal(result.errors[0].cause, cause, "The original event-publisher error must remain the native cause.")
  assert.equal(result.reasonCode, "STRATEGY_SAFETY_PAUSE_BUY_CANCEL_SAFETY_PAUSE_EVENT_NOT_PUBLISHED", "The failure must expose the exact pause decision reason.")
  assert.deepEqual(harness.calls.brokerCancels, [], "The broker must not be called before the safety-pause event is acknowledged.")
})

nodeTest("keeps cancellation blocked when its structured diagnostic logger throws", async () => {
  const cause = new Error("durable cancellation intent unavailable")
  const harness = createCancellationHarness({
    active: true,
    dependencyOverrides: {
      logger: { error: () => { throw new Error("logger unavailable") } },
      onOperationalStateCancellationIntent: async () => ({
        ok: false,
        errors: [cause],
      }),
    },
  })

  const result = await harness.cancelOwnedBuyOrders({
    reason: "PROCESS_SHUTDOWN",
    pauseOnFailure: false,
  })

  assert.equal(result.ok, false, "A logger failure must not change the durable-intent failure result.")
  assert.equal(result.errors[0].cause, cause, "The original persistence failure must remain the cause.")
  assert.deepEqual(harness.calls.brokerCancels, [], "A diagnostic failure must never permit broker cancellation.")
})

nodeTest("preserves thrown Operational State outcome persistence failures as typed causes", async () => {
  const cause = new Error("Operational State outcome write threw")
  const harness = createCancellationHarness({
    active: true,
    dependencyOverrides: {
      onOperationalStateCancellationOutcome: async () => { throw cause },
    },
  })

  const result = await harness.cancelOwnedBuyOrders({
    reason: "OPERATOR_BUY_PAUSE",
    pauseOnFailure: false,
  })

  assert.equal(result.ok, false, "A thrown outcome write must keep cancellation outcome unknown.")
  assert.equal(result.errors[0].code, "HARVESTER_CONSERVATIVE_DURABLE_INTENT_OPERATIONAL_STATE_OUTCOME_PERSISTENCE_FAILED", "A thrown outcome write must expose its stable code.")
  assert.equal(result.errors[0].cause, cause, "The thrown Operational State error must remain the native cause.")
  assert.equal(result.reasonCode, "OPERATOR_BUY_PAUSE_BUY_CANCEL_OUTCOME_NOT_DURABLE", "The result must retain the outcome decision reason.")
})

nodeTest("blocks cancellation when the strategy safety-pause event is not acknowledged", async () => {
  const cause = new Error("strategy pause event rejected")
  const harness = createCancellationHarness({
    active: true,
    dependencyOverrides: {
      eventPublisher: {
        publish: async () => ({ ok: false,
errors: [cause] }),
      },
    },
  })
  harness.state.strategySafetyPauseCancellationInProgress.add("ADAUSDT")
  harness.state.strategySafetyPauseStatuses.set("ADAUSDT", Object.freeze({
    symbol: "ADAUSDT",
    reason: "STRATEGY_EVALUATION_FAILED",
    status: "CANCELLING",
    pauseFactPersisted: true,
    pauseEventPublished: false,
  }))

  const result = await harness.cancelOwnedBuyOrders({
    reason: "STRATEGY_SAFETY_PAUSE",
    pauseOnFailure: false,
  })

  assert.equal(result.ok, false, "A rejected safety-pause event must block cancellation.")
  assert.equal(result.errors[0].code, "HARVESTER_CONSERVATIVE_DURABLE_INTENT_SAFETY_PAUSE_EVENT_NOT_ACKNOWLEDGED", "The rejected event must expose its stable code.")
  assert.equal(result.errors[0].cause, cause, "The event rejection must remain the native cause.")
  assert.deepEqual(harness.calls.brokerCancels, [], "The broker must not be called before pause-event acknowledgement.")
})

nodeTest("classifies invalid strategy safety-pause event data before broker cancellation", async () => {
  const harness = createCancellationHarness({
    active: true,
    dependencyOverrides: {
      eventPublisher: { publish: async () => ({ ok: true }) },
    },
  })
  harness.state.strategySafetyPauseCancellationInProgress.add("ADAUSDT")
  harness.state.strategySafetyPauseStatuses.set("ADAUSDT", Object.freeze({
    symbol: "ADAUSDT",
    status: "CANCELLING",
    pauseFactPersisted: true,
    pauseEventPublished: false,
  }))

  const result = await harness.cancelOwnedBuyOrders({
    reason: "STRATEGY_SAFETY_PAUSE",
    pauseOnFailure: false,
  })

  assert.equal(result.ok, false, "Invalid safety-pause event data must block cancellation.")
  assert.equal(result.errors[0].code, "HARVESTER_CONSERVATIVE_DURABLE_INTENT_SAFETY_PAUSE_EVENT_INVALID", "Invalid event data must expose its stable code.")
  assert.ok(result.errors[0].cause instanceof Error, "The mapping validation error must remain the native cause.")
  assert.deepEqual(harness.calls.brokerCancels, [], "Invalid pause-event data must never reach broker cancellation.")
})

nodeTest("wraps broker cancellation exceptions and retains unknown-outcome reason", async () => {
  const cause = new Error("broker cancel request timed out")
  let brokerCalls = 0
  const harness = createCancellationHarness({
    active: true,
    brokerOverrides: {
      cancelOrder: async () => {
        brokerCalls += 1
        throw cause
      },
    },
  })

  const result = await harness.cancelOwnedBuyOrders({
    reason: "PROCESS_SHUTDOWN",
    pauseOnFailure: false,
  })

  assert.equal(result.ok, false, "A broker timeout must remain an unknown cancellation outcome.")
  assert.equal(result.errors[0].code, "HARVESTER_CONSERVATIVE_DURABLE_INTENT_BROKER_CANCELLATION_FAILED", "A broker exception must expose its stable code.")
  assert.equal(result.errors[0].cause, cause, "The original broker exception must remain the native cause.")
  assert.equal(result.reasonCode, "SHUTDOWN_BUY_CANCELLATION_UNCONFIRMED", "The result must explain the unresolved shutdown cancellation.")
  assert.equal(brokerCalls, 1, "The broker cancellation request must be attempted exactly once.")
})



nodeTest("does not report cancellation success when the final registry read loses the terminal order", async () => {
  const harness = createCancellationHarness({ active: true })
  const { registry } = harness.state
  let reads = 0
  class RegistryWithFinalReadFailure extends OrderRegistry {
    getOrder(input) {
      reads += 1
      if (reads === 5) {
        return undefined
      }
      return super.getOrder(input)
    }

    applyUpdate(input) {
      const update = super.applyUpdate(input)
      if (!update.registry) {
        return update
      }
      return {
        ...update,
        registry: new RegistryWithFinalReadFailure({
          orders: update.registry.orders,
          ownerships: update.registry.ownerships,
        }),
      }
    }
  }
  harness.state.registry = new RegistryWithFinalReadFailure({
    orders: registry.orders,
    ownerships: registry.ownerships,
  })

  const result = await harness.cancelOwnedBuyOrders({
    reason: "PROCESS_SHUTDOWN",
    pauseOnFailure: false,
  })

  assert.equal(result.ok, false, "The workflow must not claim success without the final terminal registry state.")
  assert.equal(result.errors[0].code, CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.REGISTRY_RECONCILIATION_FAILED)
  assert.equal(result.reasonCode, "SHUTDOWN_BUY_CANCELLATION_REGISTRY_RECONCILIATION_FAILED")
  assert.match(result.explanation, /registry did not confirm/)
  assert.equal(harness.calls.brokerCancels.length, 1, "The broker cancellation must not be repeated to compensate for missing local evidence.")
})

nodeTest("reports safety-pause persistence failure without masking the original cancellation failure", async () => {
  const brokerCause = new Error("broker cancellation transport failed")
  const pauseCause = new Error("strategy safety-pause persistence failed")
  let brokerCancellationCalls = 0
  const harness = createCancellationHarness({
    active: true,
    brokerOverrides: {
      cancelOrder: async () => {
        brokerCancellationCalls += 1
        throw brokerCause
      },
    },
    contextOverrides: {
      pause: async () => { throw pauseCause },
    },
  })

  const result = await harness.cancelOwnedBuyOrders({
    reason: "PROCESS_SHUTDOWN",
    pauseOnFailure: true,
  })

  assert.equal(result.ok, false)
  assert.equal(result.errors.length, 2, "Both the original cancellation failure and failed safety-pause persistence must remain visible.")
  assert.equal(result.errors[0].cause, brokerCause)
  assert.equal(result.errors[1].code, CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.SAFETY_PAUSE_FACT_NOT_DURABLE)
  assert.equal(result.errors[1].cause, pauseCause)
  assert.equal(result.reasonCode, "SHUTDOWN_BUY_CANCELLATION_FAILURE_PAUSE_NOT_DURABLE")
  assert.match(result.explanation, /^REASON: /)
  assert.equal(brokerCancellationCalls, 1)
})

nodeTest("returns a typed failure when cancellation eligibility throws before broker I/O", async () => {
  const cause = new Error("eligibility state read failed")
  const harness = createCancellationHarness({
    active: true,
    contextOverrides: {
      ensureCancellationEligible: async () => { throw cause },
    },
  })

  const result = await harness.cancelOwnedBuyOrders({
    reason: "PROCESS_SHUTDOWN",
    pauseOnFailure: false,
  })

  assert.equal(result.ok, false)
  assert.equal(result.errors[0].code, CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.CANCELLATION_WORKFLOW_FAILED)
  assert.equal(result.errors[0].cause, cause)
  assert.equal(result.errors[0].context.operation, "execute-owned-buy-cancellation-workflow")
  assert.equal(result.reasonCode, "SHUTDOWN_BUY_CANCELLATION_PREPARATION_FAILED")
  assert.match(result.explanation, /^REASON: /)
  assert.deepEqual(harness.calls.brokerCancels, [], "An eligibility exception must never reach broker cancellation.")
})


nodeTest("fails closed when an owned BUY has an unknown broker cancellation state", async () => {
  const harness = createCancellationHarness({ active: true })
  const unknownOrder = createBuyOrder({ status: "UNKNOWN" })
  const positionId = createPositionId({
    marketId: market.id,
    strategyId: StrategyId.COIN_GRABBER,
  })
  harness.state.registry = new OrderRegistry({
    orders: [unknownOrder],
    ownerships: [{
      clientOrderId: unknownOrder.clientOrderId,
      strategyId: StrategyId.COIN_GRABBER,
      positionId,
      purpose: "CONSERVATIVE_BUY",
    }],
  })

  const result = await harness.cancelOwnedBuyOrders({
    reason: "PROCESS_SHUTDOWN",
  })

  assert.equal(result.ok, false, "An unknown owned BUY must remain unresolved until authoritative broker reconciliation.")
  assert.equal(result.reasonCode, "SHUTDOWN_BUY_CANCELLATION_UNRESOLVED_REQUIRES_RECONCILIATION")
  assert.equal(result.failureReasons[0].symbol, "ADAUSDT")
  assert.deepEqual(harness.calls.brokerCancels, [], "The broker must not receive a second cancellation while the prior outcome is unknown.")
  assert.deepEqual(harness.calls.published, [], "An unknown cancellation outcome must not be published as terminal.")
})


nodeTest("reports a broker-phase cancellation workflow failure with its stable shutdown reason", async () => {
  const cause = new Error("unknown cancellation outcome persistence failed")
  const harness = createCancellationHarness({
    active: true,
    contextOverrides: {
      markCancellationUnknown: async () => { throw cause },
    },
  })
  harness.context.cancelOrderWithOperationalState = async () => {
    throw new Error("broker cancellation transport failed")
  }

  const result = await harness.cancelOwnedBuyOrders({
    reason: "PROCESS_SHUTDOWN",
    pauseOnFailure: false,
  })

  assert.equal(result.ok, false)
  assert.equal(result.errors[0].code, CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.CANCELLATION_WORKFLOW_FAILED)
  assert.equal(result.errors[0].cause, cause)
  assert.equal(result.reasonCode, "SHUTDOWN_BUY_CANCELLATION_OUTCOME_UNCONFIRMED")
  assert.deepEqual(harness.calls.published, [])
  assert.deepEqual(harness.calls.pauses, [])
})
