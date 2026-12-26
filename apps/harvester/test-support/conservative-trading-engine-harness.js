import { CanonicalOrder, Fill, Money, Quantity } from "@coinzilla/entities"
import { addDecimal, compareDecimal, multiplyDecimal, subtractDecimal } from "@coinzilla/utils"

function resolvePlaceOrderFailure({
  placeOrderThrow,
  placeOrderFailureAfterCount,
  placeOrderCallCount,
  placeOrderFailureError,
  placeOrderFailureAfterFirst,
  remainingPlaceOrderFailures,
}) {
  if (placeOrderThrow) {
    throw new Error("socket closed")
  }
  if (placeOrderFailureAfterCount !== undefined && placeOrderCallCount.value > placeOrderFailureAfterCount) {
    return placeOrderFailureError ?? new Error("replacement rejected")
  }
  if (placeOrderFailureAfterFirst && placeOrderCallCount.value > 1) {
    return placeOrderFailureError ?? new Error("replacement rejected")
  }
  if (remainingPlaceOrderFailures.value > 0) {
    if (Number.isFinite(remainingPlaceOrderFailures.value)) {
      remainingPlaceOrderFailures.value -= 1
    }
    return placeOrderFailureError ?? new Error("broker rejected order")
  }
  return null
}

function createHarnessAcknowledgedOrder({ order, immediateFilledAcknowledgement, market, baseAsset, quoteAsset }) {
  return new CanonicalOrder({
    clientOrderId: order.clientOrderId,
    brokerOrderId: `broker-${order.clientOrderId}`,
    providerInstanceId: order.providerInstanceId,
    providerType: order.providerType,
    accountId: order.accountId,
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
      amount: immediateFilledAcknowledgement ? order.quantity : "0",
      asset: baseAsset,
    }),
    status: immediateFilledAcknowledgement ? "FILLED" : "OPEN",
    createdAt: 1,
    acknowledgedAt: 1,
    updatedAt: 1,
    ...(immediateFilledAcknowledgement ? { completedAt: 2 } : {}),
  })
}

function rememberImmediateHarnessFill({
  immediateFilledAcknowledgement,
  acknowledgedOrder,
  acknowledgedOrdersById,
  acknowledgedFillsByOrder,
  getAcknowledgedFills,
}) {
  if (!immediateFilledAcknowledgement) {
    return
  }
  acknowledgedOrdersById.set(acknowledgedOrder.brokerOrderId, acknowledgedOrder)
  acknowledgedFillsByOrder.set(
    acknowledgedOrder.brokerOrderId,
    getAcknowledgedFills({ order: acknowledgedOrder }),
  )
}

async function prepareHarnessPlaceOrder({ order, placeOrderGate, deferOrderSide, onPlaceOrder, onPlaceOrderStarted }) {
  onPlaceOrder?.({ order })
  onPlaceOrderStarted?.({ order })
  if (placeOrderGate && order.side === deferOrderSide) {
    await placeOrderGate.promise
  }
}

function createPlaceOrderHandler(options = {}) {
  return ({ order }) => executeHarnessPlaceOrder({
    order,
    options,
  })
}

async function executeHarnessPlaceOrder({ order, options }) {
  const {
    orders,
    placeOrderCallCount,
    placeOrderGate,
    deferOrderSide,
    onPlaceOrder,
    onPlaceOrderStarted,
  } = options
  placeOrderCallCount.value += 1
  orders.push(order)
  await prepareHarnessPlaceOrder({
    order,
    placeOrderGate,
    deferOrderSide,
    onPlaceOrder,
    onPlaceOrderStarted,
  })
  return resolveHarnessPlaceOrderOutcome({
    order,
    options,
  })
}

function resolveHarnessPlaceOrderOutcome({ order, options }) {
  const failure = resolvePlaceOrderFailure({
    placeOrderThrow: options.placeOrderThrow,
    placeOrderFailureAfterCount: options.placeOrderFailureAfterCount,
    placeOrderCallCount: options.placeOrderCallCount,
    placeOrderFailureError: options.placeOrderFailureError,
    placeOrderFailureAfterFirst: options.placeOrderFailureAfterFirst,
    remainingPlaceOrderFailures: options.remainingPlaceOrderFailures,
  })
  if (failure) {
    return {
      ok: false,
      errors: [failure],
    }
  }
  const acknowledgedOrder = createHarnessAcknowledgedOrder({
    order,
    immediateFilledAcknowledgement: options.immediateFilledAcknowledgement,
    market: options.market,
    baseAsset: options.baseAsset,
    quoteAsset: options.quoteAsset,
  })
  rememberImmediateHarnessFill({
    immediateFilledAcknowledgement: options.immediateFilledAcknowledgement,
    acknowledgedOrder,
    acknowledgedOrdersById: options.acknowledgedOrdersById,
    acknowledgedFillsByOrder: options.acknowledgedFillsByOrder,
    getAcknowledgedFills: options.getAcknowledgedFills,
  })
  return {
    ok: true,
    data: acknowledgedOrder,
  }
}

function resolveCancelOrderFailure({
  cancelThrow,
  cancelNotSent,
  cancelNotSentOnSuccess,
  cancelFailure,
}) {
  if (cancelThrow) {
    throw new Error("cancel socket closed")
  }
  if (cancelNotSent) {
    return {
      ok: false,
      cancellationOutcome: "NOT_SENT",
      errors: [new Error("user-data stream unavailable")],
    }
  }
  if (cancelNotSentOnSuccess) {
    return {
      ok: true,
      cancellationOutcome: "NOT_SENT",
      errors: [new Error("contradictory cancellation result")],
    }
  }
  if (cancelFailure) {
    return {
      ok: false,
      errors: [new Error("cancel denied")],
    }
  }
  return null
}

function createHarnessCanceledOrder({ order, executedQuantity, status, updatedAt, market, baseAsset }) {
  return new CanonicalOrder({
    clientOrderId: order.clientOrderId,
    brokerOrderId: order.brokerOrderId,
    providerInstanceId: order.providerInstanceId,
    providerType: order.providerType,
    accountId: order.accountId,
    market,
    side: order.side,
    type: order.type,
    limitPrice: order.limitPrice,
    originalQuantity: order.originalQuantity,
    executedQuantity: new Quantity({
      amount: executedQuantity,
      asset: baseAsset,
    }),
    status,
    createdAt: order.createdAt,
    acknowledgedAt: order.acknowledgedAt,
    updatedAt,
    completedAt: 2,
  })
}

function createCancelOrderHandler({
  cancellationIds,
  canceledOrders,
  onCancelOrderStarted,
  cancelOrderGate,
  cancelThrow,
  cancelNotSent,
  cancelNotSentOnSuccess,
  cancelFailure,
  cancelExecutedQuantity,
  cancelOrderStatus,
  cancelUpdatedAt,
  market,
  baseAsset,
} = {}) {
  return async ({ order }) => {
    cancellationIds.push(order.brokerOrderId)
    onCancelOrderStarted?.({ order })
    if (cancelOrderGate) {
      await cancelOrderGate.promise
    }
    const failure = resolveCancelOrderFailure({
      cancelThrow,
      cancelNotSent,
      cancelNotSentOnSuccess,
      cancelFailure,
    })
    if (failure) {
      return failure
    }
    canceledOrders.set(order.brokerOrderId, order)
    const executedQuantity = typeof cancelExecutedQuantity === "function"
      ? cancelExecutedQuantity({ order })
      : cancelExecutedQuantity ?? order.executedQuantity.amount
    const resolvedStatus = typeof cancelOrderStatus === "function"
      ? cancelOrderStatus({ order })
      : cancelOrderStatus
    const resolvedUpdatedAt = typeof cancelUpdatedAt === "function"
      ? cancelUpdatedAt({ order })
      : cancelUpdatedAt ?? Math.max(order.updatedAt ?? 0, 2) + 1
    return {
      ok: true,
      data: createHarnessCanceledOrder({
        order,
        executedQuantity,
        status: resolvedStatus,
        updatedAt: resolvedUpdatedAt,
        market,
        baseAsset,
      }),
    }
  }
}

function createCancellationFill({
  cancelWithFill,
  canceledOrder,
  orderId,
  incrementalExecutedQuantity,
  market,
  baseAsset,
  quoteAsset,
} = {}) {
  if (!cancelWithFill || !canceledOrder ||
      compareDecimal({
        left: incrementalExecutedQuantity,
        right: "0",
      }) <= 0) {
    return []
  }
  return [new Fill({
    tradeId: `recovery-cancel-fill-${canceledOrder.side.toLowerCase()}-${orderId}`,
    brokerOrderId: orderId,
    clientOrderId: canceledOrder.clientOrderId,
    providerInstanceId: canceledOrder.providerInstanceId,
    providerType: canceledOrder.providerType,
    accountId: canceledOrder.accountId,
    market,
    side: canceledOrder.side,
    price: canceledOrder.limitPrice,
    quantity: new Quantity({
      amount: incrementalExecutedQuantity,
      asset: baseAsset,
    }),
    quoteQuantity: new Money({
      amount: multiplyDecimal({
        left: canceledOrder.limitPrice.amount,
        right: incrementalExecutedQuantity,
      }),
      asset: quoteAsset,
    }),
    executedAt: canceledOrder.updatedAt,
    commissions: [],
    commissionStatus: "COMPLETE",
  })]
}

function getUniqueFillQuantity({ fills } = {}) {
  const uniqueFills = new Map(fills.map((fill) => [fill.id, fill]))
  return [...uniqueFills.values()].reduce((...entries) => {
    const [total, fill] = entries
    return addDecimal({
      left: total,
      right: fill.quantity.amount,
    })
  }, "0")
}

function createCancellationFillHistory({
  orderId,
  canceledOrder,
  cancelExecutedQuantity,
  cancelWithFill,
  accountedFills,
  acknowledgedFills = [],
  getTerminalFills,
  market,
  baseAsset,
  quoteAsset,
}) {
  const accountedOrderFills = accountedFills.filter((fill) => fill.brokerOrderId === orderId)
  const terminalFills = getTerminalFills({ orderId })
  const knownFills = [
    ...accountedOrderFills,
    ...acknowledgedFills,
    ...terminalFills,
  ]
  const accountedExecutedQuantity = getUniqueFillQuantity({
    fills: knownFills,
  })
  // Only authoritative fill facts establish the already-accounted quantity.
  // The cancellation snapshot is the target cumulative quantity, not evidence
  // that its executions are already represented in fill history.
  const previousExecutedQuantity = accountedExecutedQuantity
  const terminalExecutedQuantity = canceledOrder && (
    typeof cancelExecutedQuantity === "function"
      ? cancelExecutedQuantity({ order: canceledOrder })
      : cancelExecutedQuantity ?? canceledOrder.executedQuantity.amount
  )
  const incrementalExecutedQuantity = terminalExecutedQuantity !== undefined &&
    compareDecimal({
      left: terminalExecutedQuantity,
      right: previousExecutedQuantity,
    }) > 0
    ? subtractDecimal({
      left: terminalExecutedQuantity,
      right: previousExecutedQuantity,
    })
    : "0"
  const cancelFill = createCancellationFill({
    cancelWithFill,
    canceledOrder,
    orderId,
    incrementalExecutedQuantity,
    market,
    baseAsset,
    quoteAsset,
  })
  return [...knownFills, ...cancelFill]
}

function createGetFillsHandler({
  acknowledgedFillsByOrder,
  canceledOrders,
  cancelExecutedQuantity,
  cancelWithFill,
  accountedFills,
  getTerminalFills,
  market,
  baseAsset,
  quoteAsset,
  acknowledgedFillsGate,
  getFillsRequests,
} = {}) {
  return async ({ orderId, symbol }) => {
    getFillsRequests.push({
      orderId,
      symbol,
    })
    const hasAcknowledgedFills = acknowledgedFillsByOrder.has(orderId)
    if (hasAcknowledgedFills && acknowledgedFillsGate) {
      await acknowledgedFillsGate.promise
    }
    const storedFills = hasAcknowledgedFills
      ? acknowledgedFillsByOrder.get(orderId)
      : []
    const acknowledgedFills = typeof storedFills === "function"
      ? storedFills()
      : storedFills
    const canceledOrder = canceledOrders.get(orderId)
    return {
      ok: true,
      data: createCancellationFillHistory({
        orderId,
        canceledOrder,
        cancelExecutedQuantity,
        cancelWithFill,
        accountedFills,
        acknowledgedFills,
        getTerminalFills,
        market,
        baseAsset,
        quoteAsset,
      }),
    }
  }
}

function createHarnessAccountSnapshot({
  baseAsset,
  quoteAsset,
  baseFreeBalance,
  quoteFreeBalance,
  quoteCashFlowBaseline,
  portfolioBaseQuantityBaseline,
  additionalTrackedBaseQuantityBaseline,
  committedQuoteBalanceBaseline,
  committedBaseBalanceBaseline,
} = {}) {
  return {
    getFreeBalance: ({ assetId }) => assetId === quoteAsset.id
      ? new Quantity({ amount: quoteFreeBalance,
        asset: quoteAsset })
      : new Quantity({ amount: baseFreeBalance,
        asset: baseAsset }),
    getQuoteCashFlowBaseline: ({ assetId }) => assetId === quoteAsset.id ? quoteCashFlowBaseline : "0",
    getPortfolioBaseQuantityBaseline: ({ assetId }) => assetId === baseAsset.id ? portfolioBaseQuantityBaseline : "0",
    getAdditionalTrackedBaseQuantityBaseline: ({ assetId }) => assetId === baseAsset.id ? additionalTrackedBaseQuantityBaseline : "0",
    getCommittedQuoteBalanceBaseline: ({ assetId }) => assetId === quoteAsset.id ? committedQuoteBalanceBaseline : "0",
    getCommittedBaseBalanceBaseline: ({ assetId }) => assetId === baseAsset.id ? committedBaseBalanceBaseline : "0",
  }
}

function createHarnessState({ placeOrderFailure, placeOrderFailureCount } = {}) {
  return {
    orders: [],
    pauses: [],
    accountedFills: [],
    accountedFillIds: new Set(),
    completedCycles: [],
    cancellationIds: [],
    canceledOrders: new Map(),
    getFillsRequests: [],
    acknowledgedFillsByOrder: new Map(),
    acknowledgedOrdersById: new Map(),
    canonicalOrdersByClientId: new Map(),
    remainingPlaceOrderFailures: { value: placeOrderFailure ? Number.POSITIVE_INFINITY : placeOrderFailureCount },
    placeOrderCallCount: { value: 0 },
  }
}

function createSymbolFiltersHandler(options = {}) {
  const {
    getSymbolFiltersOverride,
    getMarketMetadataOverride,
    suppliedMarketMetadata,
    marketMetadata,
  } = options
  return async ({ symbol }) => getSymbolFiltersOverride
    ? getSymbolFiltersOverride({ symbol })
    : {
      ok: true,
      data: getMarketMetadataOverride ? getMarketMetadataOverride() : (suppliedMarketMetadata ?? marketMetadata),
    }
}

function createCanonicalOrderLookupHandler({
  canonicalOrdersByClientId,
  canceledOrders,
  acknowledgedOrdersById,
} = {}) {
  return async ({ orderId, clientOrderId }) => {
    const order = orderId
      ? canceledOrders.get(orderId) ?? acknowledgedOrdersById.get(orderId) ??
        [...canonicalOrdersByClientId.values()].find((candidate) => candidate.brokerOrderId === orderId)
      : canonicalOrdersByClientId.get(clientOrderId) ??
        [...canceledOrders.values()].find((candidate) => candidate.clientOrderId === clientOrderId)
    return order
      ? { ok: true,
        data: order }
      : { ok: false,
        errors: [new Error("order not found by client order ID")] }
  }
}

function createCanonicalOrderHistoryHandler({ acknowledgedOrdersById } = {}) {
  return async ({ orderId }) => ({
    ok: true,
    data: acknowledgedOrdersById.has(orderId) ? [acknowledgedOrdersById.get(orderId)] : [],
  })
}

function createEmptyOpenOrdersHandler() {
  return async () => ({ ok: true,
    data: [] })
}

function createHarnessBrokerPort({ options, state } = {}) {
  return {
    ...(options.providerIdentity ?? {}),
    getSymbolFilters: createSymbolFiltersHandler(options),
    placeOrder: createPlaceOrderHandler({ ...options,
      ...state }),
    cancelOrder: createCancelOrderHandler({ ...options,
      ...state }),
    getFills: createGetFillsHandler({ ...options,
      ...state }),
    getCanonicalOrder: createCanonicalOrderLookupHandler(state),
    getOpenOrders: createEmptyOpenOrdersHandler(),
    getCanonicalOrderHistory: createCanonicalOrderHistoryHandler(state),
  }
}

export function createHarnessBroker(options = {}) {
  const state = createHarnessState(options)
  return {
    ...state,
    broker: createHarnessBrokerPort({ options,
      state }),
    accountSnapshot: createHarnessAccountSnapshot(options),
  }
}
