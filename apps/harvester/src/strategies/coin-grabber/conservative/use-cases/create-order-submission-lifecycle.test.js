import assert from "node:assert/strict"
import nodeTest from "node:test"
import {
  Asset,
  CanonicalOrder,
  Market,
  Money,
  Quantity,
} from "@coinzilla/entities"
import { OrderRegistry } from "../../../../domain/orders/order-registry.js"
import { StrategyId } from "../../../../shared/domain/strategy-ids.js"
import { HARVESTER_EVENT_NAMES } from "../../../../application/events/event-names.js"
import { createConservativeOrderSubmissionLifecycle } from "./create-order-submission-lifecycle.js"
import {
  persistSubmissionEvidence,
  publishSubmissionFailure,
  createSubmissionFailureCallbacks,
  publishSubmissionDeferral,
} from "./create-order-submission-lifecycle-failure-handlers.js"
import { ConservativeOrderSubmissionLifecycleError, CONSERVATIVE_ORDER_SUBMISSION_LIFECYCLE_ERROR_CODES } from "./order-submission-lifecycle-error.js"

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

function createPendingSellOrder() {
  return new CanonicalOrder({
    clientOrderId: "conservative-pending-recovery-sell",
    providerInstanceId: "binanceTestnet",
    providerType: "binance",
    accountId: "binance-primary",
    market,
    side: "SELL",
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
    books: new Map(),
    completedRecoverySellSymbols: new Set(),
    completedRecoverySellOrdersBySymbol: new Map(),
    deferredEvaluations: new Set(),
  }
}

function createLifecycle({
  state = createState(),
  publishDurableIntent,
  pause,
  eventPublisher,
  reconcileFilledAcknowledgement,
} = {}) {
  return createConservativeOrderSubmissionLifecycle({
    state,
    publishDurableIntent: publishDurableIntent ?? (async () => ({
      ok: true,
      data: {
        durable: true,
      },
    })),
    pause: pause ?? (async () => undefined),
    eventPublisher: eventPublisher ?? {
      publish: async () => ({ ok: true }),
      flushWrites: async () => ({
        ok: true,
        durable: true,
      }),
    },
    reconcileFilledAcknowledgement: reconcileFilledAcknowledgement ?? (async () => ({
      ok: true,
    })),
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
  assert.equal(pauses[0].reason, "DURABLE_SUBMISSION_INTENT_NOT_COMMITTED")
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

nodeTest("rejects LPR ownership on a Conservative recovery SELL before registration or durable intent", async () => {
  const state = createState()
  let intentCalls = 0
  const lifecycle = createLifecycle({
    state,
    publishDurableIntent: async () => {
      intentCalls += 1
      return {
        ok: true,
        data: { durable: true },
      }
    },
  })
  const order = createPendingSellOrder()

  await assert.rejects(lifecycle.onPendingOrder({
    order,
    purpose: "RECOVERY_SELL",
    ownership: {
      strategyId: StrategyId.LEGACY_POSITION_REDUCER,
      positionId: "lpr-position-1",
      purpose: "RECOVERY_SELL",
    },
  }), /strategyId must be CG_coinGrabber/)

  assert.equal(intentCalls, 0, "A cross-strategy ownership mismatch must fail before durable intent persistence.")
  assert.equal(state.registry.getOrder({ clientOrderId: order.clientOrderId }), undefined)
})

nodeTest("rejects a registered Conservative recovery SELL after deterministic intent validation failure", async () => {
  const state = createState()
  const pauses = []
  const events = []
  const lifecycle = createLifecycle({
    state,
    pause: async (input) => {
      pauses.push(input)
    },
    eventPublisher: {
      publish: async (...args) => {
        events.push(args)
        return { ok: true }
      },
      flushWrites: async () => ({
        ok: true,
        durable: true,
      }),
    },
  })
  const order = createPendingSellOrder()
  const registration = await lifecycle.onPendingOrder({
    order,
    purpose: "RECOVERY_SELL",
  })
  const validationError = Object.assign(
    new TypeError("Submission owner does not match the producing strategy"),
    {
      code: "SUBMISSION_INTENT_VALIDATION_FAILED",
      failureClass: "VALIDATION",
    },
  )

  await lifecycle.onOrderValidationFailure({
    order,
    errors: [validationError],
    stage: "SUBMISSION_INTENT",
    reasonCode: validationError.code,
    explanation: "REASON: Conservative recovery SELL rejected because submission ownership validation failed; no broker request was attempted.",
  })

  assert.equal(registration.ownership.strategyId, StrategyId.COIN_GRABBER)
  assert.equal(state.registry.getOrder({ clientOrderId: order.clientOrderId }), undefined)
  assert.equal(state.deferredEvaluations.has("ADAUSDT"), true)
  assert.equal(pauses.length, 1)
  assert.equal(pauses[0].reason, "SUBMISSION_INTENT_VALIDATION_FAILED")
  assert.equal(pauses[0].error, validationError)
  assert.match(pauses[0].explanation, /^REASON: /)
  assert.equal(events.length, 1)
})

nodeTest("fails closed and pauses when Recovery SELL deferral evidence cannot be published", async () => {
  const pauses = []
  const published = []
  const publicationError = new Error("Recovery SELL deferral evidence publication failed")
  const lifecycle = createLifecycle({
    pause: async (input) => pauses.push(input),
    eventPublisher: {
      publish: (event) => {
        published.push(event)
        return {
          ok: false,
          errors: [publicationError],
        }
      },
      flushWrites: async () => ({
        ok: true,
        durable: true,
      }),
    },
  })

  await assert.rejects(lifecycle.onSubmissionDeferred({
    order: createPendingSellOrder(),
    registered: false,
    purpose: "RECOVERY_SELL",
    reason: "MARKET_PRICE_STALE",
  }), (error) => error instanceof Error)

  assert.equal(published.length, 1)
  assert.equal(pauses[0].reason, "RECOVERY_SELL_DEFERRAL_EVIDENCE_PERSISTENCE_FAILED")
})

nodeTest("fails closed when Recovery SELL deferral evidence cannot be durably flushed", async () => {
  const pauses = []
  const lifecycle = createLifecycle({
    pause: async (input) => pauses.push(input),
    eventPublisher: {
      publish: async () => ({ ok: true }),
      flushWrites: async () => ({
        ok: true,
        durable: false,
      }),
    },
  })

  await assert.rejects(lifecycle.onSubmissionDeferred({
    order: createPendingSellOrder(),
    registered: false,
    purpose: "RECOVERY_SELL",
    reason: "MARKET_PRICE_STALE",
    explanation: "REASON: Recovery SELL deferred because the market price is stale.",
  }), /not durably journaled/)

  assert.equal(pauses[0].reason, "RECOVERY_SELL_DEFERRAL_EVIDENCE_PERSISTENCE_FAILED")
})

nodeTest("rejects a Conservative validation failure when durable Journal flushing is unavailable", async () => {
  const state = createState()
  const order = createPendingBuyOrder()
  const registration = state.registry.registerPending({
    order,
    ownership: {
      strategyId: StrategyId.COIN_GRABBER,
      positionId: "conservative-position-1",
      purpose: "CONSERVATIVE_BUY",
    },
  })
  state.registry = registration.registry
  const lifecycle = createLifecycle({
    state,
    eventPublisher: {
      publish: async () => ({ ok: true }),
    },
  })

  await assert.rejects(lifecycle.onOrderValidationFailure({
    order,
    error: new Error("invalid Conservative order"),
  }), /write-only durable Journal flush capability/)

  assert.equal(state.registry.getOrder({ clientOrderId: order.clientOrderId }), undefined)
})

nodeTest("reconciles a FILLED broker acknowledgement after attaching its broker identity", async () => {
  const state = createState()
  const reconciliations = []
  const lifecycle = createLifecycle({
    state,
    reconcileFilledAcknowledgement: async (input) => {
      reconciliations.push(input)
      return { ok: true }
    },
  })
  const pendingOrder = createPendingBuyOrder()
  await lifecycle.onPendingOrder({
    order: pendingOrder,
    purpose: "CONSERVATIVE_BUY",
  })
  const acknowledgedOrder = new CanonicalOrder({
    clientOrderId: pendingOrder.clientOrderId,
    brokerOrderId: "broker-filled-1",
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
      amount: "10",
      asset: baseAsset,
    }),
    status: "FILLED",
    createdAt: 1,
  })

  await lifecycle.onAcknowledgedOrder({ order: acknowledgedOrder })

  assert.equal(state.registry.getOrder({
    clientOrderId: pendingOrder.clientOrderId,
  }).status, "UNKNOWN")
  assert.deepEqual(reconciliations, [{ order: acknowledgedOrder }])
})

nodeTest("reconciles non-FILLED broker acknowledgements as well as FILLED acknowledgements", async () => {
  const state = createState()
  const reconciliations = []
  const lifecycle = createLifecycle({
    state,
    reconcileFilledAcknowledgement: async (input) => {
      reconciliations.push(input)
      return { ok: true }
    },
  })
  const pendingOrder = createPendingBuyOrder()
  await lifecycle.onPendingOrder({
    order: pendingOrder,
    purpose: "CONSERVATIVE_BUY",
  })
  const acknowledgedOrder = new CanonicalOrder({
    clientOrderId: pendingOrder.clientOrderId,
    brokerOrderId: "broker-open-1",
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
    status: "OPEN",
    createdAt: 1,
  })

  await lifecycle.onAcknowledgedOrder({ order: acknowledgedOrder })

  assert.equal(state.registry.getOrder({
    clientOrderId: pendingOrder.clientOrderId,
  }).status, "OPEN")
  assert.deepEqual(reconciliations, [{ order: acknowledgedOrder }])
})

nodeTest("publishes durable evidence and releases a registered order when submission is deferred", async () => {
  const state = createState()
  const events = []
  const lifecycle = createLifecycle({
    state,
    eventPublisher: {
      publish: async (event) => {
        events.push(event)
        return { ok: true }
      },
      flushWrites: async () => ({
        ok: true,
        durable: true,
      }),
    },
  })
  const order = createPendingBuyOrder()
  await lifecycle.onPendingOrder({
    order,
    purpose: "CONSERVATIVE_BUY",
  })

  await lifecycle.onSubmissionDeferred({
    order,
    registered: true,
    purpose: "CONSERVATIVE_BUY",
    reason: "MARKET_PRICE_STALE",
    explanation: "REASON: Conservative BUY deferred because the market price is stale.",
  })

  assert.equal(state.registry.getOrder({
    clientOrderId: order.clientOrderId,
  }), undefined)
  assert.equal(state.deferredEvaluations.has("ADAUSDT"), true)
  assert.equal(events.length, 1)
  assert.equal(events[0].name, HARVESTER_EVENT_NAMES.ORDER_SUBMISSION_DEFERRED)
})

nodeTest("pauses and fails closed when Recovery SELL deferral evidence cannot be flushed durably", async () => {
  const state = createState()
  const pauses = []
  const lifecycle = createLifecycle({
    state,
    pause: async (input) => pauses.push(input),
    eventPublisher: {
      publish: async () => ({ ok: true }),
    },
  })

  await assert.rejects(
    lifecycle.onSubmissionDeferred({
      order: createPendingSellOrder(),
      registered: false,
      purpose: "RECOVERY_SELL",
      reason: "MARKET_PRICE_STALE",
      explanation: "REASON: Recovery SELL deferred because market data is stale.",
    }),
    /write-only durable Journal flush capability/,
  )

  assert.equal(state.deferredEvaluations.has("ADAUSDT"), true)
  assert.equal(pauses[0].reason, "RECOVERY_SELL_DEFERRAL_EVIDENCE_PERSISTENCE_FAILED")
})

nodeTest("releases a registered order when non-recovery deferral publication is lost", async () => {
  const state = createState()
  const pauses = []
  const publicationError = new Error("Conservative deferral evidence publication failed")
  const lifecycle = createLifecycle({
    state,
    pause: async (input) => pauses.push(input),
    eventPublisher: {
      publish: () => {
        throw publicationError
      },
    },
  })
  const order = createPendingBuyOrder()
  await lifecycle.onPendingOrder({
    order,
    purpose: "CONSERVATIVE_BUY",
  })

  await lifecycle.onSubmissionDeferred({
    order,
    registered: true,
    purpose: "CONSERVATIVE_BUY",
    reason: "MARKET_PRICE_STALE",
  })

  assert.equal(state.registry.getOrder({
    clientOrderId: order.clientOrderId,
  }), undefined)
  assert.equal(pauses.length, 0)
  assert.equal(state.deferredEvaluations.has("ADAUSDT"), true)
})

nodeTest("removes a definitively rejected post-only order and defers its market", async () => {
  const state = createState()
  state.books.set("ADAUSDT", {
    bestBidPrice: "0.49",
    bestAskPrice: "0.50",
  })
  const lifecycle = createLifecycle({ state })
  const order = createPendingBuyOrder()
  await lifecycle.onPendingOrder({
    order,
    purpose: "CONSERVATIVE_BUY",
  })
  const rejection = Object.assign(new Error("post-only order would take"), {
    code: "POST_ONLY_WOULD_TAKE",
  })

  await lifecycle.onSubmissionFailure({
    order,
    outcome: "REJECTED",
    error: rejection,
  })

  assert.equal(state.registry.getOrder({
    clientOrderId: order.clientOrderId,
  }), undefined)
  assert.equal(state.deferredEvaluations.has("ADAUSDT"), true)
  assert.equal(state.books.has("ADAUSDT"), false)
})

nodeTest("retains UNKNOWN state and pauses the market when broker submission outcome is uncertain", async () => {
  const state = createState()
  const pauses = []
  const lifecycle = createLifecycle({
    state,
    pause: async (input) => pauses.push(input),
  })
  const order = createPendingBuyOrder()
  await lifecycle.onPendingOrder({
    order,
    purpose: "CONSERVATIVE_BUY",
  })

  await lifecycle.onSubmissionFailure({
    order,
    outcome: "UNKNOWN",
    error: new Error("broker response timed out"),
  })

  assert.equal(state.registry.getOrder({
    clientOrderId: order.clientOrderId,
  }).status, "UNKNOWN")
  assert.equal(pauses[0].reason, "ORDER_SUBMISSION_UNKNOWN")
})

nodeTest("propagates UNKNOWN registry failure instead of releasing uncertain submission ownership", async () => {
  const state = createState()
  const lifecycle = createLifecycle({ state })
  const order = createPendingBuyOrder()
  await lifecycle.onPendingOrder({
    order,
    purpose: "CONSERVATIVE_BUY",
  })
  const { registry } = state
  const failure = new Error("UNKNOWN ownership could not be retained")
  state.registry = {
    getOwnership: (...args) => registry.getOwnership(...args),
    markUnknown: () => ({
      ok: false,
      errors: [failure],
    }),
  }

  await assert.rejects(
    lifecycle.onSubmissionFailure({
      order,
      outcome: "UNKNOWN",
      error: new Error("broker response timed out"),
    }),
    (error) => error === failure,
  )
})

nodeTest("fails closed when submission failure evidence cannot be durably flushed", async () => {
  const state = createState()
  const flushError = new Error("submission failure flush failed")
  const lifecycle = createLifecycle({
    state,
    eventPublisher: {
      publish: async () => ({ ok: true }),
      flushWrites: async () => {
        throw flushError
      },
    },
  })
  const order = createPendingBuyOrder()
  await lifecycle.onPendingOrder({
    order,
    purpose: "CONSERVATIVE_BUY",
  })

  await assert.rejects(
    lifecycle.onOrderValidationFailure({
      order,
      error: new Error("invalid order"),
    }),
    (error) => error === flushError,
  )

  assert.equal(state.registry.getOrder({
    clientOrderId: order.clientOrderId,
  }), undefined)
})

nodeTest("fails closed when submission failure evidence publication throws", async () => {
  const state = createState()
  const publicationError = new Error("submission failure publication failed")
  const lifecycle = createLifecycle({
    state,
    eventPublisher: {
      publish: () => {
        throw publicationError
      },
    },
  })
  const order = createPendingBuyOrder()
  await lifecycle.onPendingOrder({
    order,
    purpose: "CONSERVATIVE_BUY",
  })

  await assert.rejects(
    lifecycle.onOrderValidationFailure({
      order,
      error: new Error("invalid order"),
    }),
    (error) => error === publicationError,
  )

  assert.equal(state.registry.getOrder({
    clientOrderId: order.clientOrderId,
  }), undefined)
})


nodeTest("exposes owner-specific structured failures for Conservative submission lifecycle invariants", () => {
  const error = new ConservativeOrderSubmissionLifecycleError({
    code: CONSERVATIVE_ORDER_SUBMISSION_LIFECYCLE_ERROR_CODES.REJECTED_PENDING_ORDER_RELEASE_FAILED,
    message: "Conservative rejected submission could not release its pending order registration.",
    context: { clientOrderId: "client-1" },
  })

  assert.equal(error.name, "ConservativeOrderSubmissionLifecycleError")
  assert.equal(error.code, "HARVESTER_CONSERVATIVE_REJECTED_PENDING_ORDER_RELEASE_FAILED")
  assert.equal(error.context.clientOrderId, "client-1")
  assert.equal(error instanceof TypeError, false)
});


nodeTest("returns owner-specific fallback errors for rejected or non-durable submission evidence", async () => {
  const publicationFailure = await persistSubmissionEvidence({
    publication: { ok: false },
    eventPublisher: {},
  })
  assert.equal(publicationFailure.code, "HARVESTER_CONSERVATIVE_LIFECYCLE_EVIDENCE_PUBLICATION_FAILED")

  const missingFlush = await persistSubmissionEvidence({
    publication: { ok: true },
    eventPublisher: {},
  })
  assert.equal(missingFlush.code, "HARVESTER_CONSERVATIVE_DURABLE_JOURNAL_FLUSH_CAPABILITY_MISSING")

  const missingAcknowledgement = await persistSubmissionEvidence({
    publication: { ok: true },
    eventPublisher: {
      flushWrites: async () => ({ ok: true,
durable: false }),
    },
  })
  assert.equal(missingAcknowledgement.code, "HARVESTER_CONSERVATIVE_LIFECYCLE_EVIDENCE_NOT_DURABLE")
})

nodeTest("publishes submission failures with explicit and fallback decision reasons", () => {
  const events = []
  const eventPublisher = {
    publish: (event) => {
      events.push(event)
      return { ok: true }
    },
  }
  const order = createPendingBuyOrder()
  publishSubmissionFailure({
    eventPublisher,
    order,
    ownership: { strategyId: StrategyId.COIN_GRABBER },
    outcome: "UNKNOWN",
  })
  publishSubmissionFailure({
    eventPublisher,
    order,
    ownership: { strategyId: StrategyId.COIN_GRABBER },
    outcome: "REJECTED",
    error: new Error("filter rejected"),
    reasonCode: "EXCHANGE_FILTER_REJECTED",
    explanation: "REASON: Exchange filter rejected the order.",
  })

  assert.equal(events[0].data.reasonCode, "BROKER_SUBMISSION_OUTCOME_UNKNOWN")
  assert.match(events[0].data.explanation, /remains UNKNOWN/)
  assert.equal(events[1].data.reasonCode, "EXCHANGE_FILTER_REJECTED")
  assert.equal(events[1].data.explanation, "REASON: Exchange filter rejected the order.")
})

nodeTest("rejects malformed local submission deferral evidence before treating it as a notification", () => {
  const reports = []
  assert.throws(
    () => publishSubmissionDeferral({
      eventPublisher: {
        publish: () => ({ ok: true }),
        reportFailure: (input) => reports.push(input),
      },
      order: {},
      reason: "",
      purpose: "CONSERVATIVE_BUY",
      registered: false,
    }),
    (error) => error instanceof Error,
  )
  assert.ok(reports.length > 0, "The invalid mapping must be reported before the local failure is thrown.")
})


nodeTest("fails closed when a definite broker rejection cannot release its pending registry entry", async () => {
  const order = createPendingBuyOrder()
  const callbacks = createSubmissionFailureCallbacks({
    state: {
      registry: {
        getOwnership: () => ({ strategyId: StrategyId.COIN_GRABBER }),
        removePending: () => ({ removed: false }),
      },
      books: new Map(),
      deferredEvaluations: new Set(),
    },
    eventPublisher: {
      publish: () => ({ ok: true }),
      flushWrites: async () => ({ ok: true, durable: true }),
    },
    pause: async () => ({ ok: true }),
  })

  await assert.rejects(
    callbacks.onSubmissionFailure({
      order,
      error: Object.assign(new Error("post-only order would take"), {
        code: "POST_ONLY_WOULD_TAKE",
      }),
      outcome: "REJECTED",
    }),
    (error) => error.code === "HARVESTER_CONSERVATIVE_DEFINITE_REJECTION_PENDING_ORDER_REMOVAL_FORBIDDEN",
  )
})
