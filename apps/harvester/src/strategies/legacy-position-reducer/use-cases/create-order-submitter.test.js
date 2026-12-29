import assert from "node:assert/strict"
import test from "node:test"
import {
  Asset,
  CanonicalOrder,
  Market,
  Money,
  Quantity,
  TradingRules,
} from "@coinzilla/entities"
import { Portfolio } from "../../../domain/portfolio/portfolio.js"
import { OrderRegistry } from "../../../domain/orders/order-registry.js"
import { createLegacyPositionReducerAccountingWorkflow } from "./create-accounting-workflow.js"
import { createLegacyPositionReducerOrderSubmitter } from "./create-order-submitter.js"

import { createLegacyPositionReducerStopWorkflow } from "./create-stop-workflow.js"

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
const marketMetadata = {
  market,
  orderType: "LIMIT_MAKER",
  supportedOrderTypes: ["LIMIT_MAKER", "LIMIT"],
  tradingRules: new TradingRules({
    market,
    constraints: [
      {
        type: "PRICE_INCREMENT",
        status: "SUPPORTED",
        value: new Money({
          amount: "0.001",
          asset: quoteAsset,
        }),
      },
      {
        type: "QUANTITY_INCREMENT",
        status: "SUPPORTED",
        value: new Quantity({
          amount: "0.01",
          asset: baseAsset,
        }),
      },
      {
        type: "MIN_QUANTITY",
        status: "SUPPORTED",
        value: new Quantity({
          amount: "0.01",
          asset: baseAsset,
        }),
      },
      {
        type: "MIN_NOTIONAL",
        status: "SUPPORTED",
        value: new Money({
          amount: "5",
          asset: quoteAsset,
        }),
      },
    ],
  }),
}

function createSharedState() {
  return {
    portfolio: new Portfolio(),
    recoveryLedgers: new Map(),
    orderRegistry: OrderRegistry.empty(),
    legacyPositions: new Map(),
    legacyPositionReducerBuyExecutionByCycle: new Map(),
    legacyPositionReducerSellReservations: new Map(),
    legacyPositionReducerCycleStates: new Map(),
    legacyPositionReducerCycleOutcomes: new Map(),
    updateQueue: Promise.resolve(),
  }
}

function createAcknowledgedOrder({ order }) {
  return new CanonicalOrder({
    clientOrderId: order.clientOrderId,
    brokerOrderId: "broker-rs-1",
    providerInstanceId: "binance-testnet-primary",
    providerType: "binance",
    accountId: "harvester-testnet",
    market,
    side: order.side,
    type: order.type,
    limitPrice: new Money({
      amount: order.price,
      asset: quoteAsset,
    }),
    originalQuantity: new Quantity({
      amount: order.quantity,
      asset: baseAsset,
    }),
    executedQuantity: new Quantity({
      amount: "0",
      asset: baseAsset,
    }),
    status: "OPEN",
    createdAt: 1,
    acknowledgedAt: 2,
    updatedAt: 2,
  })
}

function createMemoryOperationalStateStore() {
  const records = []
  return {
    records,
    append: async (fact) => {
      records.push(fact)
      return {
        ok: true,
        data: {
          durable: true,
          record: fact,
        },
      }
    },
    readAll: async () => ({
      ok: true,
      data: {
        records: [...records],
      },
    }),
  }
}

function createSubmitterResult([submit, workflow, durableFacts]) {
  return {
    submit,
    workflow,
    durableFacts,
  }
}

function createDurableFactCallback({
  durableFacts,
  type,
  callback,
} = {}) {
  if (callback) {
    return callback
  }
  return async (fact) => {
    durableFacts.push({
      type,
      fact,
    })
    return {
      ok: true,
      data: {
        durable: true,
      },
    }
  }
}

function assertLprSubmissionNotification({ publishedEvents } = {}) {
  assert.equal(publishedEvents.length, 1,
    "One broker-acknowledged LPR order must publish exactly one outbound submission lifecycle event.")
  const [submissionEvent] = publishedEvents
  assert.equal(submissionEvent.name, "order.submitted",
    "LPR acknowledgement must publish the canonical order.submitted event consumed by Telegram.")
  assert.equal(submissionEvent.source, "harvester",
    "The LPR submission lifecycle event must use the canonical Harvester event source.")
  assert.deepEqual(submissionEvent.data.ownership, {
    strategyId: "legacy-position-reducer",
    positionId: "rs-position-1",
    purpose: "RECOVERY_BUY",
    cycleId: "rs-cycle-1",
  }, "The outbound submission event must carry the exact registered LPR order ownership.")
  assert.equal(submissionEvent.data.brokerOrderId, "broker-rs-1",
    "The outbound submission event must identify the broker-acknowledged order.")
  assert.equal(submissionEvent.data.side, "BUY",
    "The outbound submission event must preserve the acknowledged order side.")
  assert.equal(submissionEvent.data.price, "1.999",
    "The outbound submission event must preserve the acknowledged limit price.")
  assert.equal(submissionEvent.data.quantity, "5",
    "The outbound submission event must preserve the acknowledged original quantity.")
}

function createSubmitter({
  sharedState,
  broker,
  unresolved,
  onUnresolvedSubmission,
  onSellReserved,
  onDurableSubmissionIntent,
  onDurableSubmissionOutcome,
  eventPublisher,
  canSubmit = () => true,
  logger,
  debugLprSellOrder = true,
  promoteLprSellOrderTraceToWarn = false,
} = {}) {
  const workflow = createLegacyPositionReducerAccountingWorkflow({
    sharedState,
  })
  const durableFacts = []
  const submit = createLegacyPositionReducerOrderSubmitter({
    broker,
    logger,
    legacyPositionReducerAccountingWorkflow: workflow,
    onDurableSubmissionIntent: createDurableFactCallback({
      durableFacts,
      type: "INTENT",
      callback: onDurableSubmissionIntent,
    }),
    onDurableSubmissionOutcome: createDurableFactCallback({
      durableFacts,
      type: "OUTCOME",
      callback: onDurableSubmissionOutcome,
    }),
    onUnresolvedSubmission: onUnresolvedSubmission ?? (async (fact) => {
      unresolved.push(fact)
      return {
        ok: true,
        data: { durable: true },
      }
    }),
    onSellReserved,
    eventPublisher,
    onOrderValidationFailure: async () => ({
      ok: true,
      data: { refreshed: true },
    }),
    canSubmit,
    debugLprSellOrder,
    promoteLprSellOrderTraceToWarn,
  })
  return createSubmitterResult([submit, workflow, durableFacts])
}

function createAction({ side = "BUY" } = {}) {
  return {
    side,
    purpose: side === "BUY" ? "RECOVERY_BUY" : "RECOVERY_SELL",
    cycleId: "rs-cycle-1",
    positionId: "rs-position-1",
    type: "LIMIT_MAKER",
    price: "1.999",
    quantity: "5",
    ...(side === "SELL"
      ? {
          plan: {
            quantity: "5",
            recoverySellQuantity: "5",
            legacySellQuantity: "0",
            minProfit: "0.01",
          },
        }
      : {}),
  }
}

function createBroker({ onPlaceOrder, placeOrderFailure } = {}) {
  return {
    providerInstanceId: "binance-testnet-primary",
    providerType: "binance",
    accountId: "harvester-testnet",
    placeOrder: async ({ order }) => {
      onPlaceOrder?.({ order })
      if (placeOrderFailure) {
        throw new Error("broker acknowledgement timed out")
      }
      return {
        ok: true,
        data: createAcknowledgedOrder({ order }),
      }
    },
  }
}

function createDurableStopLatchCallback({ stopWorkflowResult, unresolved } = {}) {
  return async ({ order, outcome, reason, error }) => {
    unresolved.push({
      order,
      outcome,
      reason,
      error,
    })
    return stopWorkflowResult.data.latch({
      explanation: `Legacy Position Reducer submission requires operator reconciliation (${reason ?? outcome}): ${error?.message ?? "durable intent failure"}`,
      orderIdentity: {
        clientOrderId: order.clientOrderId,
      },
    })
  }
}

function assertDurableLegacyPositionReducerStop({ stopWorkflowResult, operationalStateStore } = {}) {
  assert.equal(stopWorkflowResult.data.getStopState().status, "STOPPED")
  assert.equal(operationalStateStore.records.length, 1)
  assert.equal(operationalStateStore.records[0].factType, "SAFETY_BLOCKER_RAISED")
}

function assertNoPhantomSellOrder({ sharedState, placeOrderCalls } = {}) {
  assert.equal(sharedState.orderRegistry.getActiveOrders().length, 0)
  assert.equal(placeOrderCalls, 0)
}

function assertLprSubmissionResult({
  result,
  pendingWasRegisteredBeforeBroker,
  durableFacts,
  unresolved,
  workflow,
} = {}) {
  assert.equal(result.ok, true, "The broker-acknowledged LPR submission must succeed.")
  assert.equal(result.data.submitted, true, "The LPR submitter must report the acknowledged order as submitted.")
  assert.equal(pendingWasRegisteredBeforeBroker, true, "LPR ownership must be registered before broker placement.")
  assert.equal(durableFacts.length, 2, "LPR submission intent and acknowledgement outcome must both be durable.")
  assert.equal(unresolved.length, 0, "A confirmed broker acknowledgement must not latch unresolved submission.")
  assert.equal(workflow.getActiveOrders().length, 1, "The acknowledged LPR order must remain registered as active.")
}

test("submits one LPR order through the shared executor and registers immutable LPR ownership", async () => {
  const sharedState = createSharedState()
  const unresolved = []
  const publishedEvents = []
  const eventPublisher = {
    publish(event) {
      publishedEvents.push(event)
      return { ok: true }
    },
  }
  let pendingWasRegisteredBeforeBroker = false
  const broker = createBroker({
    onPlaceOrder: ({ order }) => {
      const registered = sharedState.orderRegistry.getOrder({
        clientOrderId: order.clientOrderId,
      })
      pendingWasRegisteredBeforeBroker = registered?.status === "PENDING"
    },
  })
  const { submit, workflow, durableFacts } = createSubmitter({
    sharedState,
    broker,
    unresolved,
    eventPublisher,
  })

  const result = await submit({
    lifecycleDecision: {
      outcome: "SUBMIT",
      reasonCode: "BUY_TRANCHE_ELIGIBLE",
    },
    action: createAction(),
    marketMetadata,
  })

  assertLprSubmissionResult({
    result,
    pendingWasRegisteredBeforeBroker,
    durableFacts,
    unresolved,
    workflow,
  })
  const [submittedOrder] = result.data.submittedOrders
  assert.deepEqual(
    workflow.getOrderRegistry().getOwnership({
      clientOrderId: submittedOrder.clientOrderId,
    }),
    {
      clientOrderId: submittedOrder.clientOrderId,
      strategyId: "legacy-position-reducer",
      positionId: "rs-position-1",
      purpose: "RECOVERY_BUY",
      cycleId: "rs-cycle-1",
      brokerOrderId: "broker-rs-1",
    },
    "The acknowledged LPR order must retain its immutable strategy and Position ownership.",
  )
  assertLprSubmissionNotification({ publishedEvents })
})

test("shared volatility gate defers an LPR BUY before broker submission", async () => {
  const sharedState = createSharedState()
  const unresolved = []
  const brokerCalls = []
  const debugRecords = []
  const broker = createBroker({
    onPlaceOrder: ({ order }) => brokerCalls.push(order),
  })
  const { submit, workflow } = createSubmitter({
    sharedState,
    broker,
    unresolved,
    logger: { debug: (record) => debugRecords.push(record) },
    canSubmit: () => ({
      allowed: false,
      reason: "VOLATILITY_PROTECTION_ACTIVE",
      explanation: "REASON: LPR BUY submission blocked because the shared volatility-protection gate returned allowed=false; no broker request was attempted.",
    }),
  })

  const result = await submit({
    lifecycleDecision: {
      outcome: "SUBMIT",
      reasonCode: "BUY_TRANCHE_ELIGIBLE",
    },
    action: createAction({ side: "BUY" }),
    marketMetadata,
  })

  assert.equal(result.ok, true, "A market-protection deferral must be a handled result.")
  assert.equal(result.data.submitted, false, "A deferred BUY must never be reported as submitted.")
  assert.equal(result.data.deferred, true, "The LPR result must preserve the shared submission deferral.")
  assert.equal(result.data.reason, "VOLATILITY_PROTECTION_ACTIVE", "The exact shared-gate reason must survive the LPR submitter.")
  assert.deepEqual(brokerCalls, [], "An LPR BUY must not reach the broker while shared market volatility protection is active.")
  assert.equal(workflow.getActiveOrders().length, 0, "A deferred LPR BUY must not be registered as an active order.")
  assert.equal(unresolved.length, 0, "A known volatility deferral is not an unresolved submission.")
  const gateTrace = debugRecords.find((record) =>
    record.message === "LPR_ORDER_TRACE broker.submission.deferred_before_registration")
  assert.equal(gateTrace.reason, "VOLATILITY_PROTECTION_ACTIVE",
    "The final shared submission gate must emit its exact stable BUY blocker reason at DEBUG.")
})

test("retains an unknown LPR submission and persists sticky STOP without retry", async () => {
  const sharedState = createSharedState()
  const unresolved = []
  const operationalStateStore = createMemoryOperationalStateStore()
  const stopWorkflowResult = await createLegacyPositionReducerStopWorkflow({
    operationalStateStore,
  })
  assert.equal(stopWorkflowResult.ok, true)
  const broker = createBroker({
    placeOrderFailure: true,
  })
  const { submit, workflow } = createSubmitter({
    sharedState,
    broker,
    unresolved,
    onUnresolvedSubmission: async ({ order, outcome }) => {
      unresolved.push({
        order,
        outcome,
      })
      return stopWorkflowResult.data.latch({
        explanation: `LPR order submission is unresolved: ${outcome}`,
        orderIdentity: {
          clientOrderId: order.clientOrderId,
        },
      })
    },
  })

  const result = await submit({
    lifecycleDecision: {
      outcome: "SUBMIT",
      reasonCode: "BUY_TRANCHE_ELIGIBLE",
    },
    action: createAction(),
    marketMetadata,
  })

  assert.equal(result.ok, false)
  assert.equal(unresolved.length, 1)
  assert.equal(unresolved[0].outcome, "UNKNOWN")
  assert.equal(workflow.getActiveOrders()[0].status, "UNKNOWN")
  assert.equal(workflow.getActiveOrders().length, 1)
  assert.equal(stopWorkflowResult.data.getStopState().status, "STOPPED")
  assert.equal(operationalStateStore.records.length, 1)
  assert.equal(
    operationalStateStore.records[0].factType,
    "SAFETY_BLOCKER_RAISED",
  )
})

test("blocks LPR SELL when no durable single-cycle reservation callback is supplied", async () => {
  const sharedState = createSharedState()
  const unresolved = []
  let placeOrderCalls = 0
  const broker = createBroker({
    onPlaceOrder: () => {
      placeOrderCalls += 1
    },
  })
  const { submit } = createSubmitter({
    sharedState,
    broker,
    unresolved,
  })

  const result = await submit({
    lifecycleDecision: {
      outcome: "SUBMIT",
      reasonCode: "RECOVERY_SELL_PROFITABILITY_AND_FILTERS_PASSED",
    },
    action: createAction({ side: "SELL" }),
    marketMetadata,
  })

  assert.equal(result.ok, false)
  assert.match(result.errors[0].message, /single-cycle reservation callback/)
  assert.equal(placeOrderCalls, 0)
})

test("durably reserves the sole LPR SELL cycle before registry registration and broker I/O", async () => {
  const sharedState = createSharedState()
  const unresolved = []
  let reservedOrder
  let pendingWasRegisteredAtBroker = false
  const broker = createBroker({
    onPlaceOrder: ({ order }) => {
      pendingWasRegisteredAtBroker = sharedState.orderRegistry.getOrder({
        clientOrderId: order.clientOrderId,
      })?.status === "PENDING"
    },
  })
  const { submit, durableFacts } = createSubmitter({
    sharedState,
    broker,
    unresolved,
    onSellReserved: async ({ order, ownership, durableIntent }) => {
      assert.equal(durableIntent, true,
        "The reservation callback must run only after the durable submission intent is committed.")
      assert.equal(durableFacts[0]?.type, "INTENT", "The canonical SELL intent must be durably committed before reserving the cycle.")
      assert.equal(durableFacts[0]?.fact.ownership?.cycleId, ownership.cycleId, "The durable intent must carry the exact cycle identity before reservation.")
      reservedOrder = {
        order,
        ownership,
        pendingAlreadyRegistered: sharedState.orderRegistry.getOrder({
          clientOrderId: order.clientOrderId,
        }) !== undefined,
      }
      return {
        ok: true,
        data: { durable: true },
      }
    },
  })

  const result = await submit({
    lifecycleDecision: {
      outcome: "SUBMIT",
      reasonCode: "RECOVERY_SELL_PROFITABILITY_AND_FILTERS_PASSED",
    },
    action: createAction({ side: "SELL" }),
    marketMetadata,
  })

  assert.equal(result.ok, true, result.errors?.[0]?.message)
  assert.equal(reservedOrder.pendingAlreadyRegistered, false)
  assert.equal(reservedOrder.ownership.strategyId, "legacy-position-reducer")
  assert.equal(reservedOrder.ownership.purpose, "RECOVERY_SELL")
  assert.equal(pendingWasRegisteredAtBroker, true)
  assert.equal(durableFacts.filter((fact) => fact.type === "INTENT").length, 1, "The shared executor must reuse the already committed SELL intent instead of appending a duplicate.")
  assert.equal(unresolved.length, 0)
})

test("rejects a SELL without its original allocation plan before registration", async () => {
  const sharedState = createSharedState()
  const unresolved = []
  const broker = createBroker()
  const { submit } = createSubmitter({
    sharedState,
    broker,
    unresolved,
    onSellReserved: async () => ({
      ok: true,
      data: { durable: true },
    }),
  })
  const action = createAction({ side: "SELL" })
  delete action.plan

  const result = await submit({
    lifecycleDecision: {
      outcome: "SUBMIT",
      reasonCode: "RECOVERY_SELL_PROFITABILITY_AND_FILTERS_PASSED",
    },
    action,
    marketMetadata,
  })

  assert.equal(result.ok, false)
  assert.match(result.errors[0].message, /original mixed-SELL allocation plan/)
  assert.equal(unresolved.length, 0)
  assert.equal(sharedState.orderRegistry.getActiveOrders().length, 0)
})

test("latches durable STOP without registering an order when SELL intent persistence fails", async () => {
  const sharedState = createSharedState()
  const unresolved = []
  const operationalStateStore = createMemoryOperationalStateStore()
  const stopWorkflowResult = await createLegacyPositionReducerStopWorkflow({
    operationalStateStore,
  })
  assert.equal(stopWorkflowResult.ok, true)
  let placeOrderCalls = 0
  const broker = createBroker({
    onPlaceOrder: () => {
      placeOrderCalls += 1
    },
  })
  const { submit } = createSubmitter({
    sharedState,
    broker,
    unresolved,
    onSellReserved: async () => ({
      ok: true,
      data: { durable: true },
    }),
    onDurableSubmissionIntent: async () => ({
      ok: false,
      errors: [new Error("durable SELL intent append failed")],
    }),
    onUnresolvedSubmission: createDurableStopLatchCallback({
      stopWorkflowResult,
      unresolved,
    }),
  })

  const result = await submit({
    lifecycleDecision: {
      outcome: "SUBMIT",
      reasonCode: "RECOVERY_SELL_PROFITABILITY_AND_FILTERS_PASSED",
    },
    action: createAction({ side: "SELL" }),
    marketMetadata,
  })

  assert.equal(result.ok, false)
  assert.match(result.errors[0].message, /durable SELL intent append failed/)
  assert.equal(unresolved.length, 1,
    "A failed durable SELL intent must latch the run-local account STOP.")
  assert.equal(unresolved[0].reason, "SELL_INTENT_PERSISTENCE_FAILED")
  assertNoPhantomSellOrder({
    sharedState,
    placeOrderCalls,
  })
  assertDurableLegacyPositionReducerStop({
    stopWorkflowResult,
    operationalStateStore,
  })
})

test("latches STOP when durable intent commits but sole-SELL reservation fails", async () => {
  const sharedState = createSharedState()
  const unresolved = []
  const warnings = []
  let placeOrderCalls = 0
  const broker = createBroker({
    onPlaceOrder: () => {
      placeOrderCalls += 1
    },
  })
  const { submit, durableFacts } = createSubmitter({
    sharedState,
    broker,
    unresolved,
    logger: { debug: (event) => warnings.push(event) },
    onSellReserved: async () => ({
      ok: false,
      errors: [new Error("sole SELL reservation append failed")],
    }),
  })

  const result = await submit({
    lifecycleDecision: {
      outcome: "SUBMIT",
      reasonCode: "RECOVERY_SELL_PROFITABILITY_AND_FILTERS_PASSED",
    },
    action: createAction({ side: "SELL" }),
    marketMetadata,
  })

  assert.equal(result.ok, false, "A failed durable cycle reservation must reject SELL submission.")
  assert.match(result.errors[0].message, /sole SELL reservation append failed/,
    "The reservation failure must remain visible to the caller.")
  assert.equal(durableFacts.filter((fact) => fact.type === "INTENT").length, 1,
    "The durable intent must be committed before cycle reservation.")
  assert.equal(unresolved.length, 1,
    "A committed intent without its matching cycle reservation must latch the unresolved STOP.")
  assert.equal(unresolved[0].outcome, "UNKNOWN",
    "The incomplete durable reservation boundary must remain fail-closed.")
  assert.equal(placeOrderCalls, 0,
    "The broker must never be called when the sole-SELL reservation was not durably acknowledged.")
  assert.equal(sharedState.orderRegistry.getActiveOrders().length, 0,
    "The unsubmitted SELL must not be registered as an active broker order.")
  const messages = warnings.map((event) => event.message)
  for (const stage of [
    "reservation.cycle_reservation.request",
    "reservation.cycle_reservation.result",
    "reservation.failed",
    "reservation.unresolved_stop.request",
    "reservation.unresolved_stop.result",
  ]) {
    assert.ok(messages.includes(`LPR_ORDER_TRACE ${stage}`),
      `Enabled LPR tracing must expose the ${stage} failure/STOP boundary.`)
  }
})

test("latches STOP when the reserved sole SELL is deferred before broker submission", async () => {
  const sharedState = createSharedState()
  const unresolved = []
  const operationalStateStore = createMemoryOperationalStateStore()
  const stopWorkflowResult = await createLegacyPositionReducerStopWorkflow({
    operationalStateStore,
  })
  let placeOrderCalls = 0
  const broker = createBroker({
    onPlaceOrder: () => {
      placeOrderCalls += 1
    },
  })
  const { submit, workflow } = createSubmitter({
    sharedState,
    broker,
    unresolved,
    onSellReserved: async () => ({
      ok: true,
      data: { durable: true },
    }),
    onDurableSubmissionIntent: async () => ({
      ok: false,
      errors: [new Error("submission intent store unavailable")],
    }),
    onUnresolvedSubmission: async ({ order, outcome }) => {
      unresolved.push({
        order,
        outcome,
      })
      return stopWorkflowResult.data.latch({
        explanation: "The sole LPR SELL was reserved but submission was deferred",
        orderIdentity: {
          clientOrderId: order.clientOrderId,
        },
      })
    },
  })

  const result = await submit({
    lifecycleDecision: {
      outcome: "SUBMIT",
      reasonCode: "RECOVERY_SELL_PROFITABILITY_AND_FILTERS_PASSED",
    },
    action: createAction({ side: "SELL" }),
    marketMetadata,
  })

  assert.equal(result.ok, false)
  assert.equal(placeOrderCalls, 0)
  assert.equal(workflow.getActiveOrders().length, 0)
  assert.equal(unresolved.length, 1)
  assert.equal(unresolved[0].outcome, "UNKNOWN")
  assert.equal(stopWorkflowResult.data.getStopState().status, "STOPPED")
  assert.equal(operationalStateStore.records.length, 1)
})

test("does not call the broker when the LPR lifecycle decision is not SUBMIT", async () => {
  const sharedState = createSharedState()
  const unresolved = []
  let placeOrderCalls = 0
  const broker = createBroker({
    onPlaceOrder: () => {
      placeOrderCalls += 1
    },
  })
  const { submit } = createSubmitter({
    sharedState,
    broker,
    unresolved,
  })

  const result = await submit({
    lifecycleDecision: {
      outcome: "BLOCK",
      reasonCode: "MARKET_PAUSED",
    },
    action: undefined,
    marketMetadata,
  })

  assert.equal(result.ok, true)
  assert.equal(result.data.submitted, false)
  assert.equal(placeOrderCalls, 0)
})


test("rejects malformed Legacy Position Reducer ownership before broker placement", async () => {
  let placeOrderCalls = 0
  const { submit } = createSubmitter({
    sharedState: createSharedState(),
    broker: createBroker({
      onPlaceOrder: () => {
        placeOrderCalls += 1
      },
    }),
    unresolved: [],
  })
  const action = createAction({ side: "BUY" })
  action.positionId = " "

  const result = await submit({
    lifecycleDecision: {
      outcome: "SUBMIT",
      reasonCode: "RECOVERY_BUY_ELIGIBLE",
    },
    action,
    marketMetadata,
  })

  assert.equal(result.ok, false, "An action without Position ownership must not be submitted.")
  assert.match(result.errors[0].message, /Position and cycle ownership/,
    "The rejection must identify the incomplete canonical ownership contract.")
  assert.equal(placeOrderCalls, 0, "Invalid ownership must be rejected before broker I/O.")
})

test("validates optional order-submitter callbacks before composing the executor", () => {
  const legacyPositionReducerAccountingWorkflow = createLegacyPositionReducerAccountingWorkflow({
    sharedState: createSharedState(),
  })
  const callbacks = {
    legacyPositionReducerAccountingWorkflow,
    onDurableSubmissionIntent: async () => ({
      ok: true,
      data: { durable: true },
    }),
    onDurableSubmissionOutcome: async () => ({
      ok: true,
      data: { durable: true },
    }),
    onUnresolvedSubmission: async () => ({
      ok: true,
      data: { durable: true },
    }),
    canSubmit: async () => true,
  }

  assert.throws(() => createLegacyPositionReducerOrderSubmitter({
    ...callbacks,
    createClientOrderId: "not-a-function",
  }), /createClientOrderId must be a function/,
  "An invalid client-order-ID factory must be rejected at composition time.")
  assert.throws(() => createLegacyPositionReducerOrderSubmitter({
    ...callbacks,
    onSellReserved: "not-a-function",
  }), /onSellReserved must be a function/,
  "An invalid SELL reservation callback must be rejected at composition time.")
})


test("rejects missing actions and actions owned by another strategy", async () => {
  const unresolved = []
  const { submit } = createSubmitter({
    sharedState: createSharedState(),
    broker: createBroker(),
    unresolved,
  })
  const missingAction = await submit({
    lifecycleDecision: { outcome: "SUBMIT" },
    action: null,
    marketMetadata,
  })
  const foreignAction = await submit({
    lifecycleDecision: { outcome: "SUBMIT" },
    action: {
      ...createAction({ side: "BUY" }),
      strategyId: "COIN_GRABBER_CONSERVATIVE",
    },
    marketMetadata,
  })

  assert.equal(missingAction.ok, false, "A missing policy action must be rejected.")
  assert.match(missingAction.errors[0].message, /one policy order action/,
    "A missing action must retain the stable submission validation error.")
  assert.equal(foreignAction.ok, false, "An action owned by another strategy must be rejected.")
  assert.equal(foreignAction.errors[0].message, "Legacy Position Reducer cannot submit an order owned by another strategy",
    "A foreign strategy action must fail at the Legacy Position Reducer ownership boundary.")
  assert.equal(foreignAction.errors[0].code, "HARVESTER_RS_SELL_SUBMISSION_OWNERSHIP_INVALID",
    "Cross-strategy ownership must retain the stable Legacy Position Reducer error code.")
})

test("latches a durable STOP when SELL intent acknowledgement is not durable", async () => {
  const unresolved = []
  const fixture = createSubmitter({
    sharedState: createSharedState(),
    broker: createBroker(),
    unresolved,
    onDurableSubmissionIntent: async () => ({ ok: false }),
    onSellReserved: async () => ({
      ok: true,
      data: { durable: true },
    }),
  })

  const result = await fixture.submit({
    lifecycleDecision: { outcome: "SUBMIT" },
    action: createAction({ side: "SELL" }),
    marketMetadata,
  })

  assert.equal(result.ok, false, "A SELL without a durable intent must not reach broker placement.")
  assert.equal(result.errors[0].code, "HARVESTER_RS_SELL_SUBMISSION_INTENT_NOT_DURABLE",
    "Missing durable-intent acknowledgement must produce the typed Legacy Position Reducer failure.")
  assert.equal(unresolved[0].reason, "SELL_INTENT_PERSISTENCE_FAILED",
    "The unresolved STOP must identify the failed durable-intent boundary.")
})

test("latches a durable STOP when the sole-SELL reservation acknowledgement is not durable", async () => {
  const unresolved = []
  const fixture = createSubmitter({
    sharedState: createSharedState(),
    broker: createBroker(),
    unresolved,
    onSellReserved: async () => ({ ok: false }),
  })

  const result = await fixture.submit({
    lifecycleDecision: { outcome: "SUBMIT" },
    action: createAction({ side: "SELL" }),
    marketMetadata,
  })

  assert.equal(result.ok, false, "A SELL without a durable cycle reservation must not reach broker placement.")
  assert.equal(result.errors[0].code, "HARVESTER_RS_SELL_SUBMISSION_RESERVATION_NOT_DURABLE",
    "Missing reservation acknowledgement must produce the typed Legacy Position Reducer failure.")
  assert.equal(unresolved[0].reason, "SELL_SUBMISSION_REQUIRES_RECONCILIATION",
    "The unresolved STOP must identify the failed cycle-reservation boundary.")
})

function createRegisteredSellDeferralSubmitter({
  workflow,
  unresolved,
  durableOutcomes,
  placeOrderCalls,
}) {
  let gateCalls = 0
  return createLegacyPositionReducerOrderSubmitter({
    broker: createBroker({
      onPlaceOrder: () => {
        placeOrderCalls.count += 1
      },
    }),
    legacyPositionReducerAccountingWorkflow: workflow,
    onDurableSubmissionIntent: async () => ({
      ok: true,
      data: { durable: true },
    }),
    onDurableSubmissionOutcome: async ({ outcome }) => {
      durableOutcomes.push(outcome)
      return {
        ok: true,
        data: {
          durable: true,
          outcome,
        },
      }
    },
    onUnresolvedSubmission: async (input) => {
      unresolved.push(input)
      return {
        ok: true,
        data: { durable: true },
      }
    },
    onOrderValidationFailure: async () => ({
      ok: true,
      data: { refreshed: true },
    }),
    canSubmit: () => {
      gateCalls += 1
      return gateCalls === 1
        ? true
        : {
            allowed: false,
            reason: "MARKET_PRICE_STALE",
            explanation: "REASON: Market price became stale after pending-order registration; the broker request was not attempted.",
          }
    },
    onSellReserved: (input) => workflow.reserveSellCycle(input),
  })
}

test("releases a registered SELL reservation when the post-registration gate defers before broker placement", async () => {
  const sharedState = createSharedState()
  const workflow = createLegacyPositionReducerAccountingWorkflow({ sharedState })
  const unresolved = []
  const durableOutcomes = []
  const placeOrderCalls = { count: 0 }
  const submit = createRegisteredSellDeferralSubmitter({
    workflow,
    unresolved,
    durableOutcomes,
    placeOrderCalls,
  })

  const result = await submit({
    lifecycleDecision: { outcome: "SUBMIT" },
    action: createAction({ side: "SELL" }),
    marketMetadata,
  })

  assert.equal(result.ok, true, result.errors?.[0]?.message)
  assert.equal(result.data.submitted, false)
  assert.equal(result.data.deferred, true)
  assert.deepEqual(durableOutcomes, ["REJECTED"],
    "The durable submission intent must be closed with a known not-sent outcome.")
  assert.equal(placeOrderCalls.count, 0, "The stale post-registration gate must prevent broker placement.")
  assert.equal(unresolved.length, 0,
    "A known-not-sent deferral must not create an unresolved broker outcome or durable STOP.")
  assert.equal(workflow.getReservedSellCycleForMarket({ marketId: market.id }), undefined,
    "The exact SELL reservation must be released after durable not-sent evidence.")
  assert.equal(workflow.getCycleStateForMarket({ marketId: market.id }).status, "ACCUMULATING",
    "The cycle must return to ACCUMULATING after the unsubmitted SELL reservation is released.")
  assert.equal(workflow.getActiveOrders().length, 0,
    "The registered but never-submitted PENDING order must be removed.")
})

test("latches unresolved SELL submission when the failure callback throws", async () => {
  const sharedState = createSharedState()
  const workflow = createLegacyPositionReducerAccountingWorkflow({ sharedState })
  const callbacks = workflow.getExecutionCallbacks()
  const failureCallbackError = new Error("submission failure callback failed")
  const workflowWithCallbacks = {
    ...workflow,
    getExecutionCallbacks: () => ({
      ...callbacks,
      onSubmissionFailure: async () => {
        throw failureCallbackError
      },
    }),
  }
  const unresolved = []
  const submit = createLegacyPositionReducerOrderSubmitter({
    broker: createBroker({ placeOrderFailure: true }),
    legacyPositionReducerAccountingWorkflow: workflowWithCallbacks,
    onDurableSubmissionIntent: async () => ({
      ok: true,
      data: { durable: true },
    }),
    onDurableSubmissionOutcome: async () => ({
      ok: true,
      data: { durable: true },
    }),
    onUnresolvedSubmission: async (input) => {
      unresolved.push(input)
      return {
        ok: true,
        data: { durable: true },
      }
    },
    onOrderValidationFailure: async () => ({
      ok: true,
      data: { durable: true },
    }),
    canSubmit: () => true,
  })

  const result = await submit({
    lifecycleDecision: { outcome: "SUBMIT" },
    action: createAction({ side: "BUY" }),
    marketMetadata,
  })

  assert.equal(result.ok, false, "A failed submission callback must remain a failed result.")
  assert.equal(result.errors[0], failureCallbackError, "The original submission failure callback error must be preserved.")
  assert.equal(unresolved.length, 1, "An unknown broker outcome must still invoke the durable unresolved STOP.")
})

test("promotes durable LPR SELL submission traces to WARN when DEBUG_LPR_SELL_ORDER is enabled", async () => {
  const debugRecords = []
  const warningRecords = []
  const sharedState = createSharedState()
  const unresolved = []
  const { submit } = createSubmitter({
    sharedState,
    broker: createBroker(),
    unresolved,
    promoteLprSellOrderTraceToWarn: true,
    logger: {
      debug: (record) => debugRecords.push(record),
      warn: (record) => warningRecords.push(record),
    },
    onSellReserved: async () => ({
      ok: true,
      data: { durable: true },
    }),
  })

  const result = await submit({
    lifecycleDecision: {
      outcome: "SUBMIT",
      reasonCode: "RECOVERY_SELL_ELIGIBLE",
    },
    action: createAction({ side: "SELL" }),
    marketMetadata,
  })

  assert.equal(result.ok, true)
  assert.equal(result.data.submitted, true)
  assert.equal(debugRecords.length, 0,
    "Enabled LPR submission traces must not remain hidden at DEBUG.")
  for (const stage of [
    "reservation.intent.request",
    "reservation.cycle_reservation.request",
    "broker.place_order.request",
    "broker.acknowledgement.received",
  ]) {
    assert.ok(warningRecords.some((record) =>
      record.message === `LPR_ORDER_TRACE ${stage}`),
    `WARN output must expose ${stage} when the diagnostic flag is enabled.`)
  }
})

test("emits DEBUG traces across durable LPR SELL reservation and broker acknowledgement", async () => {
  const debugRecords = []
  const sharedState = createSharedState()
  const unresolved = []
  const broker = createBroker()
  const { submit } = createSubmitter({
    sharedState,
    broker,
    unresolved,
    logger: { debug: (record) => debugRecords.push(record) },
    onSellReserved: async () => ({
      ok: true,
      data: { durable: true },
    }),
  })
  const result = await submit({
    lifecycleDecision: {
      outcome: "SUBMIT",
      reasonCode: "RECOVERY_SELL_ELIGIBLE",
    },
    action: createAction({ side: "SELL" }),
    marketMetadata,
  })

  assert.equal(result.ok, true, "A fully acknowledged LPR SELL must complete the submission workflow.")
  assert.equal(result.data.submitted, true)
  assert.equal(unresolved.length, 0)
  const messages = debugRecords.map((event) => event.message)
  for (const stage of [
    "reservation.intent.request",
    "reservation.intent.result",
    "reservation.cycle_reservation.request",
    "reservation.cycle_reservation.result",
    "broker.pending_order.registration.request",
    "broker.pending_order.registration.result",
    "broker.place_order.request",
    "broker.place_order.response",
    "broker.acknowledgement.received",
    "broker.durable_outcome.request",
    "broker.durable_outcome.response",
  ]) {
    assert.ok(messages.includes(`LPR_ORDER_TRACE ${stage}`),
      `LPR DEBUG tracing must expose the ${stage} lifecycle boundary without an opt-in flag.`)
  }
})


function createDefiniteRejectedSellBroker({
  workflow,
  sharedState,
  telemetry,
  corruptReservation,
  corruptCycleState,
  rejection,
} = {}) {
  return {
    ...createBroker(),
    placeOrder: async ({ order }) => {
      try {
        const ownership = workflow.getOrderRegistry().getOwnership({
          clientOrderId: order.clientOrderId,
        })
        if (corruptReservation) {
          const reservation = sharedState.legacyPositionReducerSellReservations.get(ownership.cycleId)
          sharedState.legacyPositionReducerSellReservations.set(ownership.cycleId, {
            ...reservation,
            clientOrderId: "mismatched-client-order-id",
          })
        }
        if (corruptCycleState) {
          sharedState.legacyPositionReducerCycleStates.set(market.id, {
            status: "ACCUMULATING",
            cycleId: "mismatched-cycle-id",
            positionId: ownership.positionId,
          })
        }
        rejection.context = { clientOrderId: order.clientOrderId }
        return {
          ok: false,
          errors: [rejection],
        }
      } catch (error) {
        telemetry.brokerErrors.push({
          name: error?.name,
          message: error?.message,
          stack: error?.stack,
        })
        throw error
      }
    },
  }
}

function createDefiniteRejectedSellState({
  corruptReservation = false,
  corruptCycleState = false,
  rejectionCode = "DEFINITE_EXCHANGE_FILTER_REJECTED",
  rejectionMessage = "Filter failure: PERCENT_PRICE_BY_SIDE",
} = {}) {
  const sharedState = createSharedState()
  const workflow = createLegacyPositionReducerAccountingWorkflow({ sharedState })
  const telemetry = {
    unresolved: [],
    warnings: [],
    durableOutcomes: [],
    durableOutcomeCalls: [],
    filterRefreshCalls: [],
    brokerErrors: [],
    stopLatched: false,
  }
  const rejection = Object.assign(
    new Error(rejectionMessage),
    { code: rejectionCode },
  )
  const broker = createDefiniteRejectedSellBroker({
    workflow,
    sharedState,
    telemetry,
    corruptReservation,
    corruptCycleState,
    rejection,
  })
  return {
    sharedState,
    workflow,
    telemetry,
    broker,
  }
}

function createDefiniteRejectedSellSubmitter({ workflow, telemetry, broker }) {
  return createLegacyPositionReducerOrderSubmitter({
    broker,
    legacyPositionReducerAccountingWorkflow: workflow,
    onDurableSubmissionIntent: async () => ({
      ok: true,
      data: { durable: true },
    }),
    onDurableSubmissionOutcome: async ({ outcome }) => {
      telemetry.durableOutcomes.push(outcome)
      telemetry.durableOutcomeCalls.push({
        outcome,
        stack: new Error("Durable outcome callback invocation").stack,
      })
      return {
        ok: true,
        data: {
          durable: true,
          outcome,
        },
      }
    },
    onUnresolvedSubmission: async (input) => {
      telemetry.stopLatched = true
      telemetry.unresolved.push(input)
      return {
        ok: true,
        data: { durable: true },
      }
    },
    onSellReserved: (input) => workflow.reserveSellCycle(input),
    onOrderValidationFailure: async ({ order, error }) => {
      if (order.side === "SELL") {
        telemetry.filterRefreshCalls.push({
          symbol: order.market.symbol,
          reasonCode: error.code,
        })
      }
      return {
        ok: true,
        data: { refreshed: true },
      }
    },
    canSubmit: () => true,
    logger: {
      warn: (record) => telemetry.warnings.push(record),
    },
  })
}

function createDefiniteRejectedSellSubmitterFixture(options = {}) {
  const state = createDefiniteRejectedSellState(options)
  return {
    ...state,
    submit: createDefiniteRejectedSellSubmitter(state),
  }
}

function submitDefiniteRejectedSell({ submit, side = "SELL" }) {
  return submit({
    lifecycleDecision: {
      outcome: "SUBMIT",
      reasonCode: "RECOVERY_SELL_PROFITABILITY_AND_FILTERS_PASSED",
    },
    action: createAction({ side }),
    marketMetadata,
  })
}

test("releases the exact LPR SELL reservation after a definite Binance filter rejection without latching STOP", async () => {
  const fixture = createDefiniteRejectedSellSubmitterFixture()
  const result = await submitDefiniteRejectedSell(fixture)
  const { workflow } = fixture
  const { durableOutcomes, warnings, filterRefreshCalls, unresolved } = fixture.telemetry

  assert.equal(result.ok, true, "A single definite filter rejection is handled only after exact SELL cleanup succeeds.")
  assert.equal(result.data.submitted, false, "The rejected SELL must not be reported as submitted.")
  assert.equal(result.data.rejected, true, "The returned result must explicitly identify the definite rejection.")
  assert.equal(result.data.reasonCode, "DEFINITE_EXCHANGE_FILTER_REJECTED", "The handled result must preserve the exchange-filter reason code.")
  assert.deepEqual(durableOutcomes, ["REJECTED"], "The exact never-accepted SELL must have a durable REJECTED outcome before cleanup.")
  assert.equal(warnings.length, 1, "A confirmed definite rejection must emit exactly one operator-visible warning.")
  assert.equal(warnings[0].reasonCode, "DEFINITE_EXCHANGE_FILTER_REJECTED", "The warning must identify the exact rejection class.")
  assert.equal(typeof warnings[0].clientOrderId, "string",
    "The handled rejection warning must identify the exact rejected clientOrderId.")
  assert.equal(warnings[0].errorMessage, "Filter failure: PERCENT_PRICE_BY_SIDE",
    "The handled rejection warning must preserve Binance's actionable filter diagnostic.")
  assert.deepEqual(filterRefreshCalls, [{
    symbol: marketMetadata.market.symbol,
    reasonCode: "DEFINITE_EXCHANGE_FILTER_REJECTED",
  }], "Only the rejected symbol may be refreshed after a definite filter rejection.")
  assert.equal(warnings[0].price, "1.999", "The warning must retain the original profitable SELL price.")
  assert.equal(unresolved.length, 0, "A confirmed known rejection must not enter the unresolved-submission STOP path.")
  assert.equal(workflow.getReservedSellCycleForMarket({ marketId: market.id }), undefined, "The exact never-accepted SELL reservation must be released.")
  assert.equal(workflow.getCycleStateForMarket({ marketId: market.id }).status, "ACCUMULATING", "The cycle must return to ACCUMULATING only after exact reservation release.")
  assert.equal(workflow.getActiveOrders().length, 0, "The rejected pending SELL must be removed from the active order registry.")
})

test("does not report a definite LPR SELL rejection as handled when exact cleanup is not acknowledged", async () => {
  const fixture = createDefiniteRejectedSellSubmitterFixture()
  const { workflow } = fixture
  fixture.workflow = {
    ...workflow,
    getExecutionCallbacks: () => ({
      ...workflow.getExecutionCallbacks(),
      onSubmissionFailure: async () => ({
        removed: false,
        released: false,
      }),
    }),
  }
  fixture.submit = createDefiniteRejectedSellSubmitter(fixture)

  const result = await submitDefiniteRejectedSell(fixture)
  const { workflow: currentWorkflow } = fixture
  const { unresolved, warnings, stopLatched } = fixture.telemetry
  const [activeOrder] = currentWorkflow.getActiveOrders()

  assert.equal(result.ok, false,
    "A definite filter error cannot become a handled warning unless both cleanup operations are confirmed.")
  assert.equal(stopLatched, true, "Missing cleanup acknowledgement must latch the durable LPR STOP path.")
  assert.equal(unresolved.length, 1, "The unconfirmed cleanup must be recorded as one unresolved submission.")
  assert.equal(unresolved[0].reason, "SUBMISSION_FAILURE_CLEANUP_FAILED", "The STOP diagnostic must identify the failed cleanup acknowledgement.")
  assert.equal(warnings.length, 0, "A failed cleanup must never be reported as a handled rejection warning.")
  assert.ok(activeOrder, "The original pending SELL must remain registered when cleanup is not acknowledged.")
  assert.equal(activeOrder.status, "PENDING", "The original pending order identity must remain intact when cleanup is unconfirmed.")
  assert.ok(workflow.getReservedSellCycleForMarket({ marketId: market.id }), "The original reservation must remain held when its release is not confirmed.")
})

test("retains the LPR SELL reservation and latches STOP for a definite non-filter rejection", async () => {
  const fixture = createDefiniteRejectedSellSubmitterFixture({
    rejectionCode: "POST_ONLY_WOULD_TAKE",
    rejectionMessage: "Post-only order would immediately take liquidity",
  })
  const result = await submitDefiniteRejectedSell(fixture)
  const { workflow } = fixture
  const { durableOutcomes, unresolved, warnings, filterRefreshCalls, stopLatched } = fixture.telemetry
  const [activeOrder] = workflow.getActiveOrders()

  assert.equal(result.ok, false, "A definite non-filter SELL rejection must remain a failed submission.")
  assert.deepEqual(durableOutcomes, ["REJECTED"], "The post-only rejection must retain its known REJECTED outcome.")
  assert.equal(stopLatched, true, "A non-filter SELL rejection must use the existing durable STOP path.")
  assert.equal(unresolved.length, 1, "The non-filter rejection must be recorded for reconciliation.")
  assert.equal(warnings.length, 0, "Only definite exchange-filter rejections may emit the handled warning.")
  assert.equal(filterRefreshCalls.length, 0, "A post-only rejection must not trigger exchange-filter refresh.")
  assert.ok(activeOrder,
    "A definite non-filter rejection must retain the original LPR SELL order for reconciliation.")
  assert.equal(activeOrder.status, "UNKNOWN", "The original SELL identity must remain active for reconciliation.")
  assert.ok(workflow.getReservedSellCycleForMarket({ marketId: market.id }), "The non-filter rejection must retain its SELL cycle reservation.")
  assert.equal(workflow.getCycleStateForMarket({ marketId: market.id }).status, "SELL_SUBMITTED", "The SELL cycle must not reset for a non-filter rejection.")
})

test("retains the LPR SELL reservation and latches STOP when definite-rejection cleanup cannot match its exact identity", async () => {
  const fixture = createDefiniteRejectedSellSubmitterFixture({ corruptReservation: true })
  const result = await submitDefiniteRejectedSell(fixture)
  const { workflow } = fixture
  const { durableOutcomes, unresolved, stopLatched } = fixture.telemetry

  assert.equal(result.ok, false, "An identity mismatch must prevent definite rejection recovery.")
  assert.deepEqual(durableOutcomes, ["REJECTED"], "The known rejection outcome must still be durably recorded.")
  assert.equal(stopLatched, true, "A reservation identity mismatch must latch durable STOP.")
  assert.equal(unresolved.length, 1, "The mismatched reservation must be retained for reconciliation.")
  assert.equal(unresolved[0].reason, "SUBMISSION_FAILURE_CLEANUP_FAILED", "The unresolved reason must identify failed exact cleanup.")
  assert.equal(workflow.getActiveOrders().length, 1, "The original pending SELL must remain registered when reservation identity differs.")
  assert.equal(
    workflow.getReservedSellCycleForMarket({ marketId: market.id }).clientOrderId,
    "mismatched-client-order-id",
    "The mismatched reservation must not be removed.",
  )
  assert.equal(workflow.getCycleStateForMarket({ marketId: market.id }).status, "SELL_SUBMITTED", "The cycle must remain submitted when exact reservation cleanup fails.")
})


test("retains the LPR SELL reservation and latches STOP when definite-rejection cycle state does not match", async () => {
  const fixture = createDefiniteRejectedSellSubmitterFixture({ corruptCycleState: true })
  const result = await submitDefiniteRejectedSell(fixture)
  const { workflow } = fixture
  const { durableOutcomes, unresolved, stopLatched } = fixture.telemetry

  assert.equal(result.ok, false, "A cycle-state mismatch must prevent definite rejection recovery.")
  assert.deepEqual(fixture.telemetry.brokerErrors, [],
    "The broker fixture must return a definite filter rejection instead of throwing.")
  assert.deepEqual(durableOutcomes, ["REJECTED"], `The exchange rejection must remain durably recorded. Calls: ${JSON.stringify(fixture.telemetry.durableOutcomeCalls)}; broker errors: ${JSON.stringify(fixture.telemetry.brokerErrors)}`)
  assert.equal(stopLatched, true, "A cycle-state mismatch must latch durable STOP.")
  assert.equal(unresolved.length, 1, "The mismatched cycle must be retained for reconciliation.")
  assert.equal(unresolved[0].reason, "SUBMISSION_FAILURE_CLEANUP_FAILED", "The unresolved reason must identify failed cycle cleanup.")
  assert.equal(workflow.getActiveOrders().length, 1, "The original SELL must remain active when cycle state does not match.")
  assert.ok(workflow.getReservedSellCycleForMarket({ marketId: market.id }), "The original reservation must remain held after cycle-state mismatch.")
  assert.equal(workflow.getCycleStateForMarket({ marketId: market.id }).status, "ACCUMULATING", "A mismatched cycle must not be transitioned as though the rejection cleanup succeeded.")
})


test("keeps a definite LPR BUY filter rejection on STOP instead of SELL-cycle recovery", async () => {
  const fixture = createDefiniteRejectedSellSubmitterFixture()
  const result = await submitDefiniteRejectedSell({
    submit: fixture.submit,
    side: "BUY",
  })
  const { workflow } = fixture
  const { durableOutcomes, unresolved, warnings, filterRefreshCalls, stopLatched } = fixture.telemetry

  assert.equal(result.ok, false, "A definite BUY filter rejection must remain a failed submission.")
  assert.deepEqual(durableOutcomes, ["REJECTED"], "The BUY rejection must be durably recorded as known rejected.")
  assert.equal(stopLatched, true, "A BUY filter rejection must keep the existing STOP behavior.")
  assert.equal(unresolved.length, 1, "The BUY rejection must be escalated to the unresolved-submission path.")
  assert.equal(warnings.length, 0, "The LPR SELL-only handled warning must not be emitted for a BUY rejection.")
  assert.equal(filterRefreshCalls.length, 0, "A BUY filter rejection must not use the LPR SELL filter-refresh recovery path.")
  assert.equal(workflow.getActiveOrders().length, 0, "The definitely rejected BUY must not remain as a pending broker order.")
})


function createPricedSellAction({ price, floor }) {
  const action = createAction({ side: "SELL" })
  action.price = price
  action.plan.price = floor
  return action
}

function createDynamicSellTestAction() {
  return createPricedSellAction({
    price: "1.999",
    floor: "1.990",
  })
}

function createDynamicSellTestMarketMetadata() {
  return {
    ...marketMetadata,
    unvalidatedConstraints: [
      {
        type: "DYNAMIC_PRICE_BAND",
        scope: "SYMBOL",
      },
    ],
  }
}

function assertDynamicSellSubmission({
  result,
  action,
  submittedOrder,
  boundsCalls,
  unresolved,
}) {
  assert.equal(result.ok, true, result.errors?.[0]?.message)
  assert.equal(result.data.submitted, true)
  assert.equal(boundsCalls, 1)
  assert.equal(submittedOrder.price, "2.005",
    "The order must be raised into the current permitted interval without reducing the profitable floor.")
  assert.equal(action.plan.price, "1.990",
    "The strategy's original profitability floor must remain unchanged.")
  assert.equal(unresolved.length, 0)
}

test("applies fresh normalized broker bounds before durable LPR SELL reservation and submission", async () => {
  const sharedState = createSharedState()
  const unresolved = []
  let submittedOrder
  let boundsCalls = 0
  const broker = createBroker({
    onPlaceOrder: ({ order }) => {
      submittedOrder = order
    },
  })
  broker.getOrderPriceBounds = async ({ symbol, side }) => {
    boundsCalls += 1
    assert.equal(symbol, market.symbol)
    assert.equal(side, "SELL")
    return {
      ok: true,
      data: {
        status: "SUPPORTED",
        minPrice: "2.005",
        maxPrice: "2.020",
        observedAt: 100,
        source: "REFERENCE_PRICE",
      },
    }
  }
  const { submit } = createSubmitter({
    sharedState,
    broker,
    unresolved,
    onSellReserved: async () => ({
      ok: true,
      data: { durable: true },
    }),
  })
  const action = createDynamicSellTestAction()
  const dynamicMarketMetadata = createDynamicSellTestMarketMetadata()

  const result = await submit({
    lifecycleDecision: {
      outcome: "SUBMIT",
      reasonCode: "RECOVERY_SELL_PROFITABILITY_AND_FILTERS_PASSED",
    },
    action,
    marketMetadata: dynamicMarketMetadata,
  })

  assertDynamicSellSubmission({
    result,
    action,
    submittedOrder,
    boundsCalls,
    unresolved,
  })
})

function createDeferredSellBroker({ telemetry }) {
  const broker = createBroker({
    onPlaceOrder: () => {
      telemetry.placeOrderCalls += 1
    },
  })
  broker.getOrderPriceBounds = async () => ({
    ok: true,
    data: {
      status: "SUPPORTED",
      minPrice: "1.800",
      maxPrice: "1.989",
      observedAt: 100,
      source: "REFERENCE_PRICE",
    },
  })
  return broker
}

async function createDeferredSellPreflightFixture({ logger } = {}) {
  const sharedState = createSharedState()
  const unresolved = []
  const telemetry = {
    placeOrderCalls: 0,
    reservationCalls: 0,
  }
  const broker = createDeferredSellBroker({ telemetry })
  const { submit, durableFacts } = createSubmitter({
    sharedState,
    broker,
    unresolved,
    logger,
    onSellReserved: async () => {
      telemetry.reservationCalls += 1
      return {
        ok: true,
        data: {
          durable: true,
        },
      }
    },
  })
  const action = createPricedSellAction({
    price: "1.999",
    floor: "1.990",
  })
  const dynamicMarketMetadata = {
    ...marketMetadata,
    unvalidatedConstraints: [
      {
        type: "DYNAMIC_PRICE_BAND",
        scope: "SYMBOL",
      },
    ],
  }
  const result = await submit({
    lifecycleDecision: {
      outcome: "SUBMIT",
      reasonCode: "RECOVERY_SELL_PROFITABILITY_AND_FILTERS_PASSED",
    },
    action,
    marketMetadata: dynamicMarketMetadata,
  })
  return {
    result,
    telemetry,
    durableFacts,
    unresolved,
  }
}

function assertDeferredSellTrace({ trace, symbol }) {
  assert.ok(trace, "A compact market-local trace must identify why the profitable SELL was withheld.")
  assert.equal(trace.symbol, symbol)
  assert.equal(trace.side, "SELL")
  assert.equal(trace.status, "DEFERRED")
  assert.equal(trace.reasonCode, "PROFITABLE_SELL_PRICE_OUTSIDE_BROKER_BOUNDS")
  assert.equal(trace.decision, "WAIT")
  assert.equal(trace.reason, "The profitable SELL floor is above the broker's current maximum permitted price")
  assert.equal(trace.profitabilityFloor, "1.990")
  assert.equal(trace.price, "1.990")
  assert.equal(trace.minPrice, "1.800")
  assert.equal(trace.maxPrice, "1.989")
}

test("emits a compact market-local WAIT trace when profitable SELL price bounds defer submission", async () => {
  const traceRecords = []
  const fixture = await createDeferredSellPreflightFixture({
    logger: {
      debug: (record) => traceRecords.push(record),
    },
  })
  const deferredTrace = traceRecords.find((record) =>
    record.message === "LPR_ORDER_TRACE reservation.sell_submission.deferred")

  assert.equal(fixture.result.ok, true)
  assert.equal(fixture.result.data.deferred, true)
  assert.equal(fixture.result.data.reasonCode, "PROFITABLE_SELL_PRICE_OUTSIDE_BROKER_BOUNDS")
  assertDeferredSellTrace({
    trace: deferredTrace,
    symbol: market.symbol,
  })
  assert.deepEqual(fixture.telemetry, {
    placeOrderCalls: 0,
    reservationCalls: 0,
  })
  assert.equal(fixture.durableFacts.length, 0)
  assert.equal(fixture.unresolved.length, 0)
})

test("defers an LPR SELL before durable reservation when no profitable price intersects current broker bounds", async () => {
  const sharedState = createSharedState()
  const unresolved = []
  let placeOrderCalls = 0
  let reservationCalls = 0
  const broker = createBroker({
    onPlaceOrder: () => {
      placeOrderCalls += 1
    },
  })
  broker.getOrderPriceBounds = async () => ({
    ok: true,
    data: {
      status: "SUPPORTED",
      minPrice: "1.800",
      maxPrice: "1.989",
      observedAt: 100,
      source: "REFERENCE_PRICE",
    },
  })
  const { submit, durableFacts } = createSubmitter({
    sharedState,
    broker,
    unresolved,
    onSellReserved: async () => {
      reservationCalls += 1
      return {
        ok: true,
        data: { durable: true },
      }
    },
  })
  const action = createPricedSellAction({
    price: "1.999",
    floor: "1.990",
  })
  const dynamicMarketMetadata = {
    ...marketMetadata,
    unvalidatedConstraints: [{
      type: "DYNAMIC_PRICE_BAND",
      scope: "SYMBOL",
    }],
  }

  const result = await submit({
    lifecycleDecision: {
      outcome: "SUBMIT",
      reasonCode: "RECOVERY_SELL_PROFITABILITY_AND_FILTERS_PASSED",
    },
    action,
    marketMetadata: dynamicMarketMetadata,
  })

  assert.equal(result.ok, true)
  assert.equal(result.data.deferred, true)
  assert.equal(result.data.reasonCode, "PROFITABLE_SELL_PRICE_OUTSIDE_BROKER_BOUNDS")
  assert.equal(placeOrderCalls, 0)
  assert.equal(reservationCalls, 0)
  assert.equal(durableFacts.length, 0,
    "A known no-intersection condition must not create a durable submission intent or consume the sole SELL reservation.")
  assert.equal(unresolved.length, 0)
})

