import assert from "node:assert/strict"
import nodeTest from "node:test"
import {
  Asset,
  CanonicalOrder,
  Market,
  Money,
  Quantity,
} from "@coinzilla/entities"
import { createRecoverySellCancellationWorkflow } from "./create-recovery-sell-cancellation-workflow.js"
import {
  canReconcileUnknownRecoverySell,
  isMatchingCanonicalRecoverySellOrder,
} from "./recovery-sell-order-reconciliation.js"
import {
  completeConservativeFilledRecoverySell,
  markConservativeRecoverySellPending,
} from "../../strategies/coin-grabber/conservative/index.js"
import {
  canReconcileLegacyPositionReducerUnknownSell,
  validateLegacyPositionReducerRecoverySellCancellationScope,
} from "../../strategies/legacy-position-reducer/index.js"

function createFilledRecoverySellCompletion() {
  return ({ context, order: completedOrder, symbol, strategyId } = {}) => {
    if (
      (strategyId === undefined || strategyId === "CG_coinGrabber") &&
      (
        typeof context?.assertReconciledSellExecution === "function" ||
        (
          context?.pairs?.[symbol] &&
          typeof context.completeRecoveryCycle === "function"
        )
      )
    ) {
      return completeConservativeFilledRecoverySell({
        context,
        order: completedOrder,
        symbol,
      })
    }
    return {
      ok: true,
      data: {
        filled: true,
        canceled: false,
        terminalReconciled: true,
      },
    }
  }
}

function createHarness({
  order,
  expectedMarketId = "ADAUSDT",
  allowUnknownOrderReconciliation = canReconcileLegacyPositionReducerUnknownSell,
  completeFilledRecoverySell = createFilledRecoverySellCompletion(),

  markPendingRecoverySell = ({ context, symbol, strategyId } = {}) => {
    if (strategyId === undefined || strategyId === "CG_coinGrabber") {
      return markConservativeRecoverySellPending({
        context,
        symbol,
      })
    }
    return undefined
  },
} = {}) {
  const calls = []
  const state = {
    replacementIntents: new Set(),
  }
  const context = {
    state,
    logger: {
      info: (event) => calls.push({
        type: "log",
        event,
      }),
    },
    publishOrderCancelFailed: (event) => calls.push({
      type: "cancel-failed",
      event,
    }),
    pause: async (event) => calls.push({
      type: "pause",
      event,
    }),
  }
  const workflow = createRecoverySellCancellationWorkflow({
    allowUnknownOrderReconciliation,
    completeFilledRecoverySell,
    markPendingRecoverySell,
    validateCancellationScope: validateLegacyPositionReducerRecoverySellCancellationScope,
    getOwnedActiveOrders: ({ state: queryState, marketId: requestedMarketId }) => {
      assert.equal(queryState, state)
      assert.equal(requestedMarketId, expectedMarketId)
      return order ? [order] : []
    },
  })
  return {
    calls,
    state,
    context,
    workflow,
  }
}

nodeTest("LPR recovery SELL cancellation fails closed without Position and cycle ownership", async () => {
  const order = {
    side: "SELL",
    status: "OPEN",
    clientOrderId: "recovery-sell-unscoped",
    brokerOrderId: "broker-recovery-sell-unscoped",
  }
  const { workflow, context, calls } = createHarness({ order })

  const result = await workflow({
    context,
    symbol: "ADAUSDT",
    marketId: "ADAUSDT",
    strategyId: "RS_recoverySeller",
  })

  assert.equal(result.ok, false)
  assert.equal(calls.some((call) => call.type === "pause" &&
    call.event.reason === "LEGACY_POSITION_REDUCER_RECOVERY_SELL_CANCELLATION_OWNERSHIP_UNAVAILABLE"), true)
  assert.equal(calls.some((call) => call.type === "log"), false,
    "An unscoped LPR cancellation must stop before selecting or logging any SELL order.")
})

nodeTest("recovery SELL cancellation returns zero when no owned active SELL orders exist", async () => {
  const { workflow, context } = createHarness()

  const result = await workflow({
    context,
    symbol: "ADAUSDT",
    marketId: "ADAUSDT",
  })

  assert.equal(result.ok, true)
  assert.equal(result.data.canceled, 0)
})

nodeTest("recovery SELL cancellation defers while the owned order is pending acknowledgement", async () => {
  const order = {
    side: "SELL",
    status: "PENDING",
    clientOrderId: "recovery-sell-pending",
    brokerOrderId: null,
  }
  const { workflow, context, state } = createHarness({ order })

  const result = await workflow({
    context,
    symbol: "ADAUSDT",
    marketId: "ADAUSDT",
  })

  assert.equal(result.ok, true)
  assert.equal(result.data.deferred, true)
  assert.equal(result.data.reason, "RECOVERY_SELL_PENDING_ACKNOWLEDGEMENT")
  assert.equal(state.replacementIntents.has("ADAUSDT"), true)
})

nodeTest("strategy-scoped pending SELL cancellation normalizes canonical ownership identity", async () => {
  const order = {
    side: "SELL",
    status: "PENDING",
    clientOrderId: "lpr-recovery-sell-pending",
    brokerOrderId: null,
  }
  const { workflow, context, state } = createHarness({ order })
  state.registry = {
    getOwnership: () => ({
      strategyId: "legacy-position-reducer",
      positionId: "position-1",
      cycleId: "cycle-1",
    }),
  }

  const result = await workflow({
    context,
    symbol: "ADAUSDT",
    marketId: "ADAUSDT",
    strategyId: "legacy-position-reducer",
    positionId: "position-1",
    cycleId: "cycle-1",
  })

  assert.equal(result.ok, true)
  assert.equal(result.data.deferred, true)
  assert.equal(state.replacementIntents.has("ADAUSDT"), false,
    "LPR pending SELLs must not mutate Conservative replacement state.")
})

nodeTest("recovery SELL cancellation fails closed and pauses when the owned order state is unknown", async () => {
  const order = {
    side: "SELL",
    status: "UNKNOWN",
    clientOrderId: "recovery-sell-unknown",
    brokerOrderId: null,
  }
  const { workflow, context, calls } = createHarness({ order })
  let canonicalLookups = 0
  context.broker = {
    getCanonicalOrder: async () => {
      canonicalLookups += 1
      return {
        ok: true,
        data: null,
      }
    },
  }

  const result = await workflow({
    context,
    symbol: "ADAUSDT",
    marketId: "ADAUSDT",
  })

  assert.equal(result.ok, false)
  assert.equal(canonicalLookups, 0,
    "The legacy/CG cancellation path must retain its existing fail-closed UNKNOWN behavior without RS canonical lookup.")
  assert.equal(calls.some((call) => call.type === "cancel-failed" &&
    call.event.outcome === "ORDER_STATE_UNKNOWN"), true)
  assert.equal(calls.some((call) => call.type === "pause" &&
    call.event.reason === "RECOVERY_SELL_ORDER_STATE_UNKNOWN"), true)
})


function createRecoverySellerCanonicalOrder({
  status,
  market,
  baseAsset,
  quoteAsset,
  includeBrokerOrderId = true,
  executedQuantity = "0",
} = {}) {
  return new CanonicalOrder({
    clientOrderId: "recovery-sell-unknown",
    ...(includeBrokerOrderId
      ? {
        brokerOrderId: "broker-recovery-sell",
      }
      : {}),
    market,
    side: "SELL",
    type: "LIMIT_MAKER",
    limitPrice: new Money({
      amount: "1",
      asset: quoteAsset,
    }),
    originalQuantity: new Quantity({
      amount: "10",
      asset: baseAsset,
    }),
    executedQuantity: new Quantity({
      amount: executedQuantity,
      asset: baseAsset,
    }),
    status,
    createdAt: 1,
    acknowledgedAt: 2,
    updatedAt: 3,
  })
}

function createRecoverySellerOrderRegistry({ initialOrder, ownership } = {}) {
  let registeredOrder = initialOrder
  const registry = {
    getOwnership: () => ownership,
    getOrder: () => registeredOrder,
    attachAcknowledgedBrokerOrderId: () => ({
      registry,
      applied: true,
    }),
    applyUpdate: ({ order }) => {
      registeredOrder = order
      return {
        registry,
        unknown: false,
        stale: false,
      }
    },
  }
  return {
    registry,
    getRegisteredOrder: () => registeredOrder,
  }
}

function configureCanonicalSellCancellationContext({
  context,
  canceledOrder,
  calls,
} = {}) {
  context.ensureCancellationEligible = async () => ({ ok: true })
  context.publishDurableIntent = async () => ({ ok: true })
  context.cancelOrderWithOperationalState = async ({ order }) => {
    assert.equal(order.status, "OPEN",
      "Cancellation must use the authoritative broker status, never the stale UNKNOWN registry value.")
    return {
      ok: true,
      data: canceledOrder,
    }
  }
  context.markCancellationUnknown = async () => ({ ok: true })
  context.markCancellationFailure = async () => ({ ok: true })
  context.publishOrderCancelled = (event) => calls.push({
    type: "cancelled",
    event,
  })
  context.reconcileTerminalOrderFills = async () => ({ ok: true })
}

function createUnknownRecoverySellerOrderFixture({
  canceledStatus = "CANCELED",
  canceledExecutedQuantity = "0",
  strategyId = "RS_recoverySeller",
} = {}) {
  const baseAsset = new Asset({
    id: "asset:ADA",
    code: "ADA",
  })
  const quoteAsset = new Asset({
    id: "asset:USDT",
    code: "USDT",
  })
  const market = new Market({
    venue: "binance",
    symbol: "ADAUSDT",
    baseAsset,
    quoteAsset,
  })
  const orderOptions = {
    market,
    baseAsset,
    quoteAsset,
  }
  const unknownOrder = createRecoverySellerCanonicalOrder({
    ...orderOptions,
    status: "UNKNOWN",
    includeBrokerOrderId: false,
  })
  const canonicalOpenOrder = createRecoverySellerCanonicalOrder({
    ...orderOptions,
    status: "OPEN",
  })
  const canceledOrder = createRecoverySellerCanonicalOrder({
    ...orderOptions,
    status: canceledStatus,
    executedQuantity: canceledExecutedQuantity,
  })
  const ownership = {
    strategyId,
    positionId: "position-1",
    cycleId: "cycle-1",
  }
  const registryFixture = createRecoverySellerOrderRegistry({
    initialOrder: unknownOrder,
    ownership,
  })
  return {
    market,
    baseAsset,
    quoteAsset,
    unknownOrder,
    canonicalOpenOrder,
    canceledOrder,
    ownership,
    ...registryFixture,
  }
}

function configureUnknownRecoverySellerRuntimeContext({
  context,
  unknownOrder,
  canonicalOpenOrder,
  registry,
  calls,
  reconcileOwnedOrderFillsResult,
}) {
  context.broker = {
    getCanonicalOrder: async ({ symbol, orderId, clientOrderId }) => {
      assert.equal(symbol, "ADAUSDT")
      assert.equal(orderId, undefined)
      assert.equal(clientOrderId, unknownOrder.clientOrderId)
      return {
        ok: true,
        data: canonicalOpenOrder,
      }
    },
  }
  context.reconcileOwnedOrderFills = async ({ order }) => {
    assert.equal(order.clientOrderId, unknownOrder.clientOrderId)
    calls.push({
      type: "reconciled-order-fills",
      clientOrderId: order.clientOrderId,
    })
    if (reconcileOwnedOrderFillsResult?.ok === false) {
      await context.pause({
        symbol: "ADAUSDT",
        reason: "REST_ACTIVE_ORDER_FILL_RECONCILIATION_FAILED",
        error: reconcileOwnedOrderFillsResult.errors?.[0],
      })
      return reconcileOwnedOrderFillsResult
    }
    registry.applyUpdate({ order: canonicalOpenOrder })
    return {
      ok: true,
      data: {
        order: canonicalOpenOrder,
        reconciledFills: 1,
      },
    }
  }
}

function createUnknownRecoverySellerRuntimeFixture({
  orderFixture,
  reconcileOwnedOrderFillsResult,
} = {}) {
  const {
    market,
    unknownOrder,
    canonicalOpenOrder,
    canceledOrder,
    ownership,
    registry,
  } = orderFixture
  const { workflow, context, state, calls } = createHarness({
    order: unknownOrder,
    expectedMarketId: market.id,
    allowUnknownOrderReconciliation: ({ strategyId, order } = {}) =>
      strategyId === "CG_coinGrabber" ||
      canReconcileLegacyPositionReducerUnknownSell({
        strategyId,
        order,
      }),
  })
  state.registry = registry
  state.reconciledTerminalOrderClientIds = new Set()
  configureUnknownRecoverySellerRuntimeContext({
    context,
    unknownOrder,
    canonicalOpenOrder,
    registry,
    calls,
    reconcileOwnedOrderFillsResult,
  })
  configureCanonicalSellCancellationContext({
    context,
    canceledOrder,
    calls,
  })
  return {
    workflow,
    context,
    state,
    calls,
    ownership,
  }
}


function createOpenRecoverySellerRuntimeFixture({
  canceledStatus = "CANCELED",
  canceledExecutedQuantity = "0",
  strategyId = "RS_recoverySeller",
} = {}) {
  const orderFixture = createUnknownRecoverySellerOrderFixture({
    canceledStatus,
    canceledExecutedQuantity,
    strategyId,
  })
  const registryFixture = createRecoverySellerOrderRegistry({
    initialOrder: orderFixture.canonicalOpenOrder,
    ownership: orderFixture.ownership,
  })
  const { workflow, context, state, calls } = createHarness({
    order: orderFixture.canonicalOpenOrder,
    expectedMarketId: orderFixture.market.id,
  })
  state.registry = registryFixture.registry
  Object.assign(state, {
    reconciledTerminalOrderClientIds: new Set(),
    completedOrderTransitions: new Set(),
    completedRecoverySellSymbols: new Set(),
    completedRecoverySellOrdersBySymbol: new Map(),
    sellExecutionTotals: new Map(),
  })
  configureCanonicalSellCancellationContext({
    context,
    canceledOrder: orderFixture.canceledOrder,
    calls,
  })
  return {
    workflow,
    context,
    state,
    calls,
    orderFixture,
    getRegisteredOrder: registryFixture.getRegisteredOrder,
  }
}

nodeTest("reconciles an UNKNOWN RS SELL without canceling when only validating current coverage", async () => {
  const orderFixture = createUnknownRecoverySellerOrderFixture()
  const runtimeFixture = createUnknownRecoverySellerRuntimeFixture({
    orderFixture,
  })
  const result = await runtimeFixture.workflow({
    context: runtimeFixture.context,
    symbol: "ADAUSDT",
    marketId: orderFixture.market.id,
    strategyId: "RS_recoverySeller",
    positionId: runtimeFixture.ownership.positionId,
    cycleId: runtimeFixture.ownership.cycleId,
    reconcileOnly: true,
  })

  assert.equal(result.ok, true)
  assert.equal(result.data.reconciledOrders.length, 1)
  assert.equal(result.data.reconciledOrders[0], orderFixture.canonicalOpenOrder)
  assert.equal(orderFixture.getRegisteredOrder(), orderFixture.canonicalOpenOrder)
  assert.equal(runtimeFixture.calls.some((call) => call.type === "reconciled-order-fills"), true,
    "Canonical status must be followed by complete history/fill reconciliation.")
  assert.equal(runtimeFixture.calls.some((call) => call.type === "cancelled"), false,
    "A read-only reconciliation must never issue a broker cancellation.")
})

nodeTest("does not preserve UNKNOWN SELL coverage when canonical fill reconciliation fails", async () => {
  const orderFixture = createUnknownRecoverySellerOrderFixture()
  const failure = {
    ok: false,
    errors: [new Error("canonical fill history is incomplete")],
    failure: {
      category: "ACCOUNTING_INTEGRITY",
      stage: "REST_STREAM_EXECUTION_LAG",
      retryable: false,
    },
  }
  const runtimeFixture = createUnknownRecoverySellerRuntimeFixture({
    orderFixture,
    reconcileOwnedOrderFillsResult: failure,
  })
  const result = await runtimeFixture.workflow({
    context: runtimeFixture.context,
    symbol: "ADAUSDT",
    marketId: orderFixture.market.id,
    strategyId: "RS_recoverySeller",
    positionId: runtimeFixture.ownership.positionId,
    cycleId: runtimeFixture.ownership.cycleId,
    reconcileOnly: true,
  })

  assert.equal(result.ok, false, "Incomplete canonical active-SELL fill history must fail the read-only reconciliation path.")
  assert.equal(result.failure.stage, "REST_STREAM_EXECUTION_LAG", "The workflow must preserve the canonical execution-lag failure stage.")
  assert.equal(runtimeFixture.calls.some((call) => call.type === "pause"), true, "The affected market must be paused when canonical fill history is incomplete.")
  assert.equal(runtimeFixture.calls.some((call) => call.type === "cancelled"), false, "A failed read-only reconciliation must never cancel or replace the active SELL.")
})

nodeTest("fails closed when UNKNOWN SELL reconciliation lacks canonical fill-history capability", async () => {
  const orderFixture = createUnknownRecoverySellerOrderFixture()
  const fixture = createUnknownRecoverySellerRuntimeFixture({ orderFixture })
  delete fixture.context.reconcileOwnedOrderFills

  const result = await fixture.workflow({
    context: fixture.context,
    symbol: "ADAUSDT",
    marketId: orderFixture.market.id,
    strategyId: "RS_recoverySeller",
    positionId: fixture.ownership.positionId,
    cycleId: fixture.ownership.cycleId,
    reconcileOnly: true,
  })

  assert.equal(result.ok, false,
    "An UNKNOWN Recovery SELL must not remain active coverage without canonical fill-history reconciliation.")
  assert.equal(result.errors[0].code, "HARVESTER_RECOVERY_SELL_ACTIVE_FILL_RECONCILIATION_UNAVAILABLE",
    "Missing canonical fill-history capability must retain its stable Recovery SELL error code.")
  assert.equal(fixture.calls.some((call) => call.type === "pause" &&
    call.event.reason === "RECOVERY_SELL_ORDER_STATE_UNKNOWN"), true,
  "The affected market must pause when canonical active-order fill history cannot be obtained.")
})

nodeTest("fails closed when UNKNOWN SELL fill reconciliation returns no canonical order", async () => {
  const orderFixture = createUnknownRecoverySellerOrderFixture()
  const fixture = createUnknownRecoverySellerRuntimeFixture({ orderFixture })
  fixture.context.reconcileOwnedOrderFills = async () => ({
    ok: true,
    data: {},
  })

  const result = await fixture.workflow({
    context: fixture.context,
    symbol: "ADAUSDT",
    marketId: orderFixture.market.id,
    strategyId: "RS_recoverySeller",
    positionId: fixture.ownership.positionId,
    cycleId: fixture.ownership.cycleId,
    reconcileOnly: true,
  })

  assert.equal(result.ok, false,
    "An UNKNOWN SELL cannot be preserved when fill reconciliation omits its canonical order.")
  assert.equal(result.errors[0].code, "HARVESTER_RECOVERY_SELL_ACTIVE_FILL_RECONCILIATION_ORDER_MISSING",
    "A missing reconciled canonical order must retain its stable failure code.")
})

nodeTest("reconciles a terminal canonical SELL during read-only UNKNOWN-order reconciliation", async () => {
  const orderFixture = createUnknownRecoverySellerOrderFixture()
  const fixture = createUnknownRecoverySellerRuntimeFixture({ orderFixture })
  const terminalOrder = createRecoverySellerCanonicalOrder({
    status: "CANCELED",
    market: orderFixture.market,
    baseAsset: orderFixture.market.baseAsset,
    quoteAsset: orderFixture.market.quoteAsset,
  })
  fixture.context.reconcileOwnedOrderFills = async () => ({
    ok: true,
    data: {
      order: terminalOrder,
    },
  })
  let brokerCancellationCalls = 0
  fixture.context.cancelOrderWithOperationalState = async () => {
    brokerCancellationCalls += 1
    return {
      ok: true,
      data: orderFixture.canceledOrder,
    }
  }

  const result = await fixture.workflow({
    context: fixture.context,
    symbol: "ADAUSDT",
    marketId: orderFixture.market.id,
    strategyId: "RS_recoverySeller",
    positionId: fixture.ownership.positionId,
    cycleId: fixture.ownership.cycleId,
    reconcileOnly: true,
  })

  assert.equal(result.ok, true,
    "A canonical terminal SELL must be handed to terminal fill accounting without issuing cancellation.")
  assert.equal(result.data.reconciledOrders.length, 1,
    "The terminal canonical SELL must be included in the read-only reconciliation result.")
  assert.equal(brokerCancellationCalls, 0,
    "Read-only UNKNOWN-order reconciliation must never call the broker cancellation port.")
})

nodeTest("reconciles an UNKNOWN RS SELL from the broker's canonical order before canceling it", async () => {
  const orderFixture = createUnknownRecoverySellerOrderFixture()
  const runtimeFixture = createUnknownRecoverySellerRuntimeFixture({
    orderFixture,
  })
  const result = await runtimeFixture.workflow({
    context: runtimeFixture.context,
    symbol: "ADAUSDT",
    marketId: orderFixture.market.id,
    strategyId: "RS_recoverySeller",
    positionId: runtimeFixture.ownership.positionId,
    cycleId: runtimeFixture.ownership.cycleId,
  })

  assert.equal(result.ok, true)
  assert.equal(result.data.canceled, 1)
  assert.equal(orderFixture.getRegisteredOrder(), orderFixture.canceledOrder,
    "The registry must retain the authoritative terminal cancellation response.")
  assert.equal(runtimeFixture.state.reconciledTerminalOrderClientIds.has(
    orderFixture.unknownOrder.clientOrderId,
  ), true)
  assert.equal(runtimeFixture.calls.some((call) => call.type === "cancelled"), true)
})


nodeTest("publishes an identity-rich failure when cancellation races with a non-CANCELED terminal state", async () => {
  const orderFixture = createUnknownRecoverySellerOrderFixture({
    canceledStatus: "EXPIRED",
  })
  const runtimeFixture = createUnknownRecoverySellerRuntimeFixture({
    orderFixture,
  })

  const result = await runtimeFixture.workflow({
    context: runtimeFixture.context,
    symbol: "ADAUSDT",
    marketId: orderFixture.market.id,
    strategyId: "RS_recoverySeller",
    positionId: runtimeFixture.ownership.positionId,
    cycleId: runtimeFixture.ownership.cycleId,
  })

  assert.equal(result.ok, true)
  const cancellationFailure = runtimeFixture.calls.find((call) =>
    call.type === "cancel-failed" && call.event.outcome === "TERMINAL_STATE_CHANGED")
  assert.ok(cancellationFailure, "A terminal race must be published as a cancellation outcome.")
  assert.equal(cancellationFailure.event.error.context.marketSymbol, "ADAUSDT")
  assert.equal(cancellationFailure.event.error.context.clientOrderId, orderFixture.canceledOrder.clientOrderId)
})

nodeTest("preserves symbol and order context when Recovery SELL cycle completion fails", async () => {
  const orderFixture = createUnknownRecoverySellerOrderFixture({
    canceledStatus: "FILLED",
    canceledExecutedQuantity: "10",
    strategyId: "CG_coinGrabber",
  })
  const runtimeFixture = createUnknownRecoverySellerRuntimeFixture({
    orderFixture,
  })
  Object.assign(runtimeFixture.state, {
    completedOrderTransitions: new Set(),
    completedRecoverySellSymbols: new Set(),
    completedRecoverySellOrdersBySymbol: new Map(),
    sellExecutionTotals: new Map(),
  })
  runtimeFixture.context.assertReconciledSellExecution = () => {}
  runtimeFixture.context.pairs = {
    ADAUSDT: {
      keepQuantity: 1,
      minProfit: 1,
    },
  }
  runtimeFixture.context.completeRecoveryCycle = async () => ({ ok: false })

  const result = await runtimeFixture.workflow({
    context: runtimeFixture.context,
    symbol: "ADAUSDT",
    marketId: orderFixture.market.id,
    strategyId: "CG_coinGrabber",
    positionId: runtimeFixture.ownership.positionId,
    cycleId: runtimeFixture.ownership.cycleId,
  })

  assert.equal(result.ok, false)
  assert.equal(result.errors[0].context.marketSymbol, "ADAUSDT")
  assert.equal(result.errors[0].context.clientOrderId, orderFixture.canceledOrder.clientOrderId)
  assert.equal(runtimeFixture.calls.some((call) => call.type === "pause" &&
    call.event.reason === "RECOVERY_CYCLE_COMPLETION_FAILED"), true)
})

nodeTest("publishes successful completion after a fully filled Recovery SELL is reconciled", async () => {
  const orderFixture = createUnknownRecoverySellerOrderFixture({
    canceledStatus: "FILLED",
    canceledExecutedQuantity: "10",
    strategyId: "CG_coinGrabber",
  })
  const runtimeFixture = createUnknownRecoverySellerRuntimeFixture({
    orderFixture,
  })
  Object.assign(runtimeFixture.state, {
    completedOrderTransitions: new Set(),
    completedRecoverySellSymbols: new Set(),
    completedRecoverySellOrdersBySymbol: new Map(),
    sellExecutionTotals: new Map(),
    trailingBuy: new Map(),
  })
  runtimeFixture.context.assertReconciledSellExecution = () => {}
  runtimeFixture.context.pairs = {
    ADAUSDT: {
      keepQuantity: 1,
      minProfit: 1,
    },
  }
  runtimeFixture.context.completeRecoveryCycle = async () => ({
    ok: true,
    data: {
      eligible: true,
      freeQuantity: "0",
      realizedNetProfit: "1",
    },
  })

  const result = await runtimeFixture.workflow({
    context: runtimeFixture.context,
    symbol: "ADAUSDT",
    marketId: orderFixture.market.id,
    strategyId: "CG_coinGrabber",
    positionId: runtimeFixture.ownership.positionId,
    cycleId: runtimeFixture.ownership.cycleId,
  })

  assert.equal(result.ok, true,
    "A fully filled Recovery SELL with reconciled execution and eligible cycle completion must succeed.")
  assert.equal(result.data.canceled, 1,
    "The cancellation coordinator must finish the single terminal SELL transition.")
  assert.equal(runtimeFixture.state.reconciledTerminalOrderClientIds.has(orderFixture.canceledOrder.clientOrderId), true,
    "The canonical terminal SELL must be marked reconciled before cycle completion.")
  assert.equal(runtimeFixture.state.completedRecoverySellSymbols.has("ADAUSDT"), false,
    "Publishing a completed cycle must clear its in-progress completion marker.")
  assert.equal(runtimeFixture.state.trailingBuy.get("ADAUSDT"), true,
    "A successfully completed recovery cycle must enable the configured trailing BUY transition.")
})

nodeTest("keeps an UNKNOWN RS SELL fail-closed when canonical broker lookup fails", async () => {
  const orderFixture = createUnknownRecoverySellerOrderFixture()
  const runtimeFixture = createUnknownRecoverySellerRuntimeFixture({
    orderFixture,
  })
  runtimeFixture.context.broker.getCanonicalOrder = async () => ({
    ok: false,
    errors: [new Error("broker lookup unavailable")],
  })

  const result = await runtimeFixture.workflow({
    context: runtimeFixture.context,
    symbol: "ADAUSDT",
    marketId: orderFixture.market.id,
    strategyId: "RS_recoverySeller",
    positionId: runtimeFixture.ownership.positionId,
    cycleId: runtimeFixture.ownership.cycleId,
  })

  assert.equal(result.ok, false)
  assert.equal(orderFixture.getRegisteredOrder(), orderFixture.unknownOrder)
  assert.equal(runtimeFixture.calls.some((call) => call.type === "pause" &&
    call.event.reason === "RECOVERY_SELL_ORDER_STATE_UNKNOWN"), true)
  assert.equal(runtimeFixture.calls.some((call) => call.type === "cancelled"), false)
})


function createStaleRecoverySellCancellationRegistry({ canonicalOpenOrder, canceledOrder, ownership } = {}) {
  let registeredOrder = canonicalOpenOrder
  let staleCancellationResponse = true
  const registry = {
    getOwnership: () => ownership,
    getOrder: () => registeredOrder,
    applyUpdate: ({ order }) => {
      if (order === canceledOrder && staleCancellationResponse) {
        staleCancellationResponse = false
        return {
          registry,
          unknown: false,
          stale: true,
        }
      }
      registeredOrder = order
      return {
        registry,
        unknown: false,
        stale: false,
      }
    },
  }
  return {
    registry,
    getRegisteredOrder: () => registeredOrder,
  }
}

function createStaleRecoverySellCancellationFixture({ orderFixture } = {}) {
  const { market, canonicalOpenOrder, canceledOrder, ownership } = orderFixture
  const { registry, getRegisteredOrder } = createStaleRecoverySellCancellationRegistry({
    canonicalOpenOrder,
    canceledOrder,
    ownership,
  })
  const { workflow, context, state, calls } = createHarness({
    order: canonicalOpenOrder,
    expectedMarketId: market.id,
  })
  state.registry = registry
  state.reconciledTerminalOrderClientIds = new Set()
  let canonicalLookups = 0
  context.broker = {
    getCanonicalOrder: async ({ symbol, orderId }) => {
      canonicalLookups += 1
      assert.equal(symbol, "ADAUSDT")
      assert.equal(orderId, "broker-recovery-sell")
      return {
        ok: true,
        data: canceledOrder,
      }
    },
  }
  configureCanonicalSellCancellationContext({
    context,
    canceledOrder,
    calls,
  })
  return {
    workflow,
    context,
    state,
    calls,
    ownership,
    getRegisteredOrder,
    getCanonicalLookups: () => canonicalLookups,
  }
}

nodeTest("reconciles a stale RS SELL cancellation response with canonical broker state", async () => {
  const orderFixture = createUnknownRecoverySellerOrderFixture()
  const runtimeFixture = createStaleRecoverySellCancellationFixture({
    orderFixture,
  })
  const result = await runtimeFixture.workflow({
    context: runtimeFixture.context,
    symbol: "ADAUSDT",
    marketId: orderFixture.market.id,
    strategyId: "RS_recoverySeller",
    positionId: runtimeFixture.ownership.positionId,
    cycleId: runtimeFixture.ownership.cycleId,
  })

  assert.equal(result.ok, true)
  assert.equal(result.data.canceled, 1)
  assert.equal(runtimeFixture.getCanonicalLookups(), 1)
  assert.equal(runtimeFixture.getRegisteredOrder(), orderFixture.canceledOrder)
  assert.equal(runtimeFixture.state.reconciledTerminalOrderClientIds.has(
    orderFixture.canceledOrder.clientOrderId,
  ), true)
})


nodeTest("cancels a canonical active Recovery SELL after durable intent is accepted", async () => {
  const fixture = createOpenRecoverySellerRuntimeFixture()

  const result = await fixture.workflow({
    context: fixture.context,
    symbol: "ADAUSDT",
    marketId: fixture.orderFixture.market.id,
  })

  assert.equal(result.ok, true, "A canonical active Recovery SELL must be canceled after the durable intent boundary.")
  assert.equal(result.data.canceled, 1, "The workflow must report the single confirmed cancellation.")
  assert.equal(fixture.getRegisteredOrder(), fixture.orderFixture.canceledOrder,
    "The registry must retain the canonical terminal cancellation response.")
  assert.equal(fixture.state.reconciledTerminalOrderClientIds.has(
    fixture.orderFixture.canonicalOpenOrder.clientOrderId,
  ), true, "The terminal order must be marked as reconciled.")
})

nodeTest("fails closed with a typed error when cancellation intent is not durable and has no cause", async () => {
  const fixture = createOpenRecoverySellerRuntimeFixture()
  let cancellationCalls = 0
  fixture.context.publishDurableIntent = async () => ({ ok: false })
  fixture.context.cancelOrderWithOperationalState = async () => {
    cancellationCalls += 1
    return {
      ok: true,
      data: fixture.orderFixture.canceledOrder,
    }
  }

  const result = await fixture.workflow({
    context: fixture.context,
    symbol: "ADAUSDT",
    marketId: fixture.orderFixture.market.id,
  })

  assert.equal(result.ok, false,
    "A missing durable cancellation acknowledgement must fail closed even without a provider error.")
  assert.equal(result.errors[0].code, "HARVESTER_RECOVERY_SELL_CANCEL_INTENT_NOT_DURABLE",
    "The generated cancellation-intent failure must retain its stable code.")
  assert.equal(cancellationCalls, 0,
    "The broker must not receive a cancellation before durable intent is acknowledged.")
})

nodeTest("fails closed when terminal FILLED SELL execution cannot be reconciled", async () => {
  const orderFixture = createUnknownRecoverySellerOrderFixture({
    canceledStatus: "FILLED",
    canceledExecutedQuantity: "10",
    strategyId: "CG_coinGrabber",
  })
  const fixture = createUnknownRecoverySellerRuntimeFixture({ orderFixture })
  Object.assign(fixture.state, {
    completedOrderTransitions: new Set(),
    completedRecoverySellSymbols: new Set(),
    completedRecoverySellOrdersBySymbol: new Map(),
    sellExecutionTotals: new Map(),
  })
  const reconciliationError = new Error("canonical terminal SELL fills are incomplete")
  fixture.context.assertReconciledSellExecution = () => {
    throw reconciliationError
  }

  const result = await fixture.workflow({
    context: fixture.context,
    symbol: "ADAUSDT",
    marketId: orderFixture.market.id,
    strategyId: "CG_coinGrabber",
    positionId: fixture.ownership.positionId,
    cycleId: fixture.ownership.cycleId,
  })

  assert.equal(result.ok, false,
    "Cycle completion must not run while the terminal SELL execution is not reconciled.")
  assert.equal(result.errors[0], reconciliationError,
    "The canonical execution reconciliation error must remain the failure cause.")
  assert.equal(fixture.calls.some((call) => call.type === "pause" &&
    call.event.reason === "RECOVERY_SELL_FILL_RECONCILIATION_FAILED"), true,
  "The affected market must pause when terminal SELL fill reconciliation fails.")
})

nodeTest("blocks a fully filled SELL when recovery cycle completion is not eligible", async () => {
  const orderFixture = createUnknownRecoverySellerOrderFixture({
    canceledStatus: "FILLED",
    canceledExecutedQuantity: "10",
    strategyId: "CG_coinGrabber",
  })
  const fixture = createUnknownRecoverySellerRuntimeFixture({ orderFixture })
  Object.assign(fixture.state, {
    completedOrderTransitions: new Set(),
    completedRecoverySellSymbols: new Set(),
    completedRecoverySellOrdersBySymbol: new Map(),
    sellExecutionTotals: new Map(),
  })
  fixture.context.assertReconciledSellExecution = () => {}
  fixture.context.pairs = {
    ADAUSDT: {
      keepQuantity: 1,
      minProfit: 1,
    },
  }
  fixture.context.publishRecoveryCycleNotCompleted = () => {}
  fixture.context.completeRecoveryCycle = async () => ({
    ok: true,
    data: {
      eligible: false,
      reason: "RECOVERY_PROFIT_TARGET_NOT_MET",
    },
  })

  const result = await fixture.workflow({
    context: fixture.context,
    symbol: "ADAUSDT",
    marketId: orderFixture.market.id,
    strategyId: "CG_coinGrabber",
    positionId: fixture.ownership.positionId,
    cycleId: fixture.ownership.cycleId,
  })

  assert.equal(result.ok, false,
    "A terminal FILLED SELL must not complete the recovery cycle when its profitability gate is not met.")
  assert.equal(result.errors[0].code, "HARVESTER_RECOVERY_SELL_CYCLE_COMPLETION_BLOCKED",
    "An ineligible recovery cycle must retain its stable completion error code.")
  assert.equal(fixture.calls.some((call) => call.type === "pause" &&
    call.event.reason === "RECOVERY_PROFIT_TARGET_NOT_MET"), true,
  "The market must pause rather than advertise an ineligible cycle as completed.")
})

nodeTest("does not call the broker when Recovery SELL cancellation intent is not durable", async () => {
  const fixture = createOpenRecoverySellerRuntimeFixture()
  const failure = new Error("cancellation intent persistence unavailable")
  let cancellationCalls = 0
  fixture.context.publishDurableIntent = async () => ({
    ok: false,
    errors: [failure],
  })
  fixture.context.cancelOrderWithOperationalState = async () => {
    cancellationCalls += 1
    return {
      ok: true,
      data: fixture.orderFixture.canceledOrder,
    }
  }

  const result = await fixture.workflow({
    context: fixture.context,
    symbol: "ADAUSDT",
    marketId: fixture.orderFixture.market.id,
  })

  assert.equal(result.ok, false, "A non-durable cancellation intent must fail closed.")
  assert.equal(result.errors[0], failure, "The durable-intent failure must remain the returned cause.")
  assert.equal(cancellationCalls, 0, "Broker cancellation must not run before the intent is durable.")
  assert.equal(fixture.calls.some((call) => call.type === "pause" &&
    call.event.reason === "RECOVERY_SELL_CANCEL_INTENT_NOT_DURABLE"), true,
  "The affected market must be paused when cancellation intent persistence fails.")
})

nodeTest("rejects a non-FILLED terminal Recovery SELL that reports its full original quantity", async () => {
  const fixture = createOpenRecoverySellerRuntimeFixture({
    canceledExecutedQuantity: "10",
  })

  const result = await fixture.workflow({
    context: fixture.context,
    symbol: "ADAUSDT",
    marketId: fixture.orderFixture.market.id,
  })

  assert.equal(result.ok, false, "A non-FILLED terminal status cannot report the entire original quantity as executed.")
  assert.equal(result.errors[0].code, "HARVESTER_RECOVERY_SELL_TERMINAL_QUANTITY_MISMATCH",
    "The quantity/status inconsistency must retain its stable failure code.")
  assert.equal(fixture.calls.some((call) => call.type === "pause" &&
    call.event.reason === "RECOVERY_SELL_TERMINAL_STATUS_QUANTITY_MISMATCH"), true,
  "The market must pause rather than accept contradictory terminal execution facts.")
})


nodeTest("does not publish or cancel when Recovery SELL cancellation eligibility is denied", async () => {
  const fixture = createOpenRecoverySellerRuntimeFixture()
  const eligibilityError = new Error("Recovery SELL cancellation is not eligible")
  let intentCalls = 0
  let cancellationCalls = 0
  fixture.context.ensureCancellationEligible = async () => ({
    ok: false,
    errors: [eligibilityError],
  })
  fixture.context.publishDurableIntent = async () => {
    intentCalls += 1
    return { ok: true }
  }
  fixture.context.cancelOrderWithOperationalState = async () => {
    cancellationCalls += 1
    return {
      ok: true,
      data: fixture.orderFixture.canceledOrder,
    }
  }

  const result = await fixture.workflow({
    context: fixture.context,
    symbol: "ADAUSDT",
    marketId: fixture.orderFixture.market.id,
  })

  assert.equal(result.ok, false, "An ineligible cancellation must fail closed.")
  assert.equal(result.errors[0], eligibilityError, "The eligibility failure must remain the original cause.")
  assert.equal(intentCalls, 0, "No cancellation intent may be published before eligibility is confirmed.")
  assert.equal(cancellationCalls, 0, "The broker must not be called when cancellation is ineligible.")
})

nodeTest("marks an unconfirmed Recovery SELL cancellation UNKNOWN when the broker call throws", async () => {
  const fixture = createOpenRecoverySellerRuntimeFixture()
  const brokerError = new Error("broker cancellation acknowledgement timed out")
  let unknownCalls = 0
  fixture.context.cancelOrderWithOperationalState = async () => {
    throw brokerError
  }
  fixture.context.markCancellationUnknown = async ({ error }) => {
    unknownCalls += 1
    assert.equal(error, brokerError)
    return {
      ok: false,
      errors: [brokerError],
    }
  }

  const result = await fixture.workflow({
    context: fixture.context,
    symbol: "ADAUSDT",
    marketId: fixture.orderFixture.market.id,
  })

  assert.equal(result.ok, false, "An unconfirmed broker cancellation must not be treated as success.")
  assert.equal(result.errors[0], brokerError, "The broker timeout must remain the failure cause.")
  assert.equal(unknownCalls, 1, "An uncertain cancellation must be recorded as UNKNOWN exactly once.")
})

nodeTest("rejects a broker cancellation response that is not a canonical order", async () => {
  const fixture = createOpenRecoverySellerRuntimeFixture()
  const responseError = new Error("broker cancellation response is not canonical")
  let failureCalls = 0
  fixture.context.cancelOrderWithOperationalState = async () => ({
    ok: true,
    data: { clientOrderId: fixture.orderFixture.canonicalOpenOrder.clientOrderId },
  })
  fixture.context.markCancellationFailure = async ({ error }) => {
    failureCalls += 1
    assert.equal(error.code, "HARVESTER_RECOVERY_SELL_CANCEL_NOT_CANONICAL")
    return {
      ok: false,
      errors: [responseError],
    }
  }

  const result = await fixture.workflow({
    context: fixture.context,
    symbol: "ADAUSDT",
    marketId: fixture.orderFixture.market.id,
  })

  assert.equal(result.ok, false, "A non-canonical broker response must fail closed.")
  assert.equal(result.errors[0], responseError, "The operational cancellation failure must be preserved.")
  assert.equal(failureCalls, 1, "The cancellation failure must be durably classified exactly once.")
})


nodeTest("reconciles a filled aggressive grid SELL without completing a Conservative recovery cycle", async () => {
  const runtimeFixture = createOpenRecoverySellerRuntimeFixture({
    canceledStatus: "FILLED",
    canceledExecutedQuantity: "10",
    strategyId: "GC-aggressive",
  })
  runtimeFixture.context.strategyId = "CG_coinGrabber"
  let conservativeCycleCompletions = 0
  runtimeFixture.context.assertReconciledSellExecution = () => {}
  runtimeFixture.context.completeRecoveryCycle = async () => {
    conservativeCycleCompletions += 1
    return { ok: true }
  }

  const result = await runtimeFixture.workflow({
    context: runtimeFixture.context,
    symbol: "ADAUSDT",
    marketId: runtimeFixture.orderFixture.market.id,
    strategyId: "GC-aggressive",
    positionId: runtimeFixture.orderFixture.ownership.positionId,
    cycleId: runtimeFixture.orderFixture.ownership.cycleId,
  })

  assert.equal(result.ok, true, JSON.stringify(result.errors?.map((error) => ({
    code: error.code,
    message: error.message,
    context: error.context,
  }))))
  assert.equal(conservativeCycleCompletions, 0)
  assert.equal(
    runtimeFixture.state.reconciledTerminalOrderClientIds.has(
      runtimeFixture.orderFixture.canonicalOpenOrder.clientOrderId,
    ),
    true,
    "The terminal exchange fill must still be reconciled through the shared execution path.",
  )
})



nodeTest("reconciles a filled Legacy Position Reducer SELL without completing a Conservative recovery cycle", async () => {
  const runtimeFixture = createOpenRecoverySellerRuntimeFixture({
    canceledStatus: "FILLED",
    canceledExecutedQuantity: "10",
    strategyId: "legacy-position-reducer",
  })
  runtimeFixture.context.strategyId = "CG_coinGrabber"
  let conservativeCycleCompletions = 0
  runtimeFixture.context.assertReconciledSellExecution = () => {}
  runtimeFixture.context.completeRecoveryCycle = async () => {
    conservativeCycleCompletions += 1
    return { ok: true }
  }

  const result = await runtimeFixture.workflow({
    context: runtimeFixture.context,
    symbol: "ADAUSDT",
    marketId: runtimeFixture.orderFixture.market.id,
    strategyId: "legacy-position-reducer",
    positionId: runtimeFixture.orderFixture.ownership.positionId,
    cycleId: runtimeFixture.orderFixture.ownership.cycleId,
  })

  assert.equal(result.ok, true)
  assert.equal(conservativeCycleCompletions, 0)
  assert.equal(
    runtimeFixture.state.reconciledTerminalOrderClientIds.has(
      runtimeFixture.orderFixture.canonicalOpenOrder.clientOrderId,
    ),
    true,
  )
})


nodeTest("reconciles partial SELL fills and remaining quantity when cancellation races with execution", async () => {
  const runtimeFixture = createOpenRecoverySellerRuntimeFixture({
    canceledExecutedQuantity: "4",
  })
  let reconciledTerminalOrder
  runtimeFixture.context.reconcileTerminalOrderFills = async ({ order }) => {
    reconciledTerminalOrder = order
    return { ok: true }
  }

  const result = await runtimeFixture.workflow({
    context: runtimeFixture.context,
    symbol: "ADAUSDT",
    marketId: runtimeFixture.orderFixture.market.id,
    strategyId: runtimeFixture.orderFixture.ownership.strategyId,
    positionId: runtimeFixture.orderFixture.ownership.positionId,
    cycleId: runtimeFixture.orderFixture.ownership.cycleId,
  })

  assert.equal(result.ok, true)
  assert.equal(reconciledTerminalOrder.status, "CANCELED")
  assert.equal(reconciledTerminalOrder.executedQuantity.amount, "4")
  assert.equal(reconciledTerminalOrder.remainingQuantity.amount, "6")
  assert.equal(
    runtimeFixture.state.reconciledTerminalOrderClientIds.has(
      runtimeFixture.orderFixture.canonicalOpenOrder.clientOrderId,
    ),
    true,
    "Partial execution must be reconciled before shutdown treats the cancellation as terminal.",
  )
})


nodeTest("canonical Recovery SELL matching requires broker, client and market identity", () => {
  const fixture = createUnknownRecoverySellerOrderFixture()
  const order = {
    clientOrderId: fixture.canonicalOpenOrder.clientOrderId,
    brokerOrderId: fixture.canonicalOpenOrder.brokerOrderId,
    market: fixture.market,
  }

  assert.equal(
    isMatchingCanonicalRecoverySellOrder({
      canonicalOrder: fixture.canonicalOpenOrder,
      order,
    }),
    true,
    "The authoritative canonical SELL with matching broker/client/market identity must be accepted.",
  )
  assert.equal(
    isMatchingCanonicalRecoverySellOrder({
      canonicalOrder: fixture.canonicalOpenOrder,
      order: {
        ...order,
        brokerOrderId: "different-broker-order",
      },
    }),
    false,
    "A canonical order with a different broker identity must be rejected.",
  )
  assert.equal(
    isMatchingCanonicalRecoverySellOrder({
      canonicalOrder: fixture.canonicalOpenOrder,
      order: {
        ...order,
        market: { id: "binance:OTHERUSDT" },
      },
    }),
    false,
    "A canonical order from another market must be rejected.",
  )
})

nodeTest("UNKNOWN Recovery SELL reconciliation requires same-strategy ownership and canonical capabilities", () => {
  const fixture = createUnknownRecoverySellerOrderFixture()
  const context = {
    broker: {
      getCanonicalOrder: async () => ({ ok: true }),
    },
    reconcileOwnedOrderFills: async () => ({ ok: true }),
    state: {
      registry: {
        getOwnership: () => fixture.ownership,
      },
    },
  }

  assert.equal(
    canReconcileUnknownRecoverySell({
      context,
      order: fixture.unknownOrder,
      strategyId: fixture.ownership.strategyId,
    }),
    true,
    "Canonical reconciliation is allowed only when the registered order belongs to the selected strategy.",
  )
  assert.equal(
    canReconcileUnknownRecoverySell({
      context,
      order: fixture.unknownOrder,
      strategyId: "CG_coinGrabber",
    }),
    false,
    "A different strategy must not reconcile this Recovery SELL.",
  )
  assert.equal(
    canReconcileUnknownRecoverySell({
      context: {
        ...context,
        broker: {},
      },
      order: fixture.unknownOrder,
      strategyId: fixture.ownership.strategyId,
    }),
    false,
    "UNKNOWN reconciliation must fail closed when canonical broker lookup is unavailable.",
  )
})
