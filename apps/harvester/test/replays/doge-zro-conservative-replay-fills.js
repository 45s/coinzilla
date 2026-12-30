import {
  Asset,
  Balance,
  CanonicalOrder,
  Commission,
  Fill,
  Order,
  Quantity,
} from "@coinzilla/entities";
import {
  addDecimal,
  compareDecimal,
  maxDecimal,
  multiplyDecimal,
  subtractDecimal,
} from "@coinzilla/utils";

export function createDogeReplayCommission({
  state,
  order,
  executedBaseQuantity,
  executedQuoteQuantity,
  commissionAmount,
  commissionAsset,
}) {
  const { makerRate, takerRate } = state.marketConfiguration.fees
  const rate = order.type === "LIMIT_MAKER"
    ? makerRate
    : maxDecimal({
      left: makerRate,
      right: takerRate,
    });
  const asset = order.side === "BUY" ? order.market.baseAsset : order.market.quoteAsset;
  const basis = order.side === "BUY" ? executedBaseQuantity : executedQuoteQuantity;
  return {
    commissionAmount: commissionAmount ?? multiplyDecimal({
      left: basis,
      right: rate,
    }),
    commissionAsset: commissionAsset ?? asset.code,
  };
}

export function calculateDogeReplayFillBalanceDeltas({
  order,
  executedBaseQuantity,
  executedQuoteQuantity,
  commission,
}) {
  const baseAssetCode = order.market.baseAsset.code
  const quoteAssetCode = order.market.quoteAsset.code
  const commissionAmount = String(commission.commissionAmount)
  const isBuy = order.side === "BUY"
  const baseFee = commission.commissionAsset === baseAssetCode
  const quoteFee = commission.commissionAsset === quoteAssetCode
  return {
    base: baseFee
      ? (isBuy ? subtractDecimal : addDecimal)({
        left: executedBaseQuantity,
        right: commissionAmount,
      })
      : executedBaseQuantity,
    quote: quoteFee
      ? (isBuy ? addDecimal : subtractDecimal)({
        left: executedQuoteQuantity,
        right: commissionAmount,
      })
      : executedQuoteQuantity,
    isBuy,
  }
}

export function applyDogeReplayFillToAccountBalances({
  state,
  order,
  tradeId,
  executedBaseQuantity,
  executedQuoteQuantity,
  commission,
}) {
  const fillId = String(tradeId)
  if (state.appliedFillIds.has(fillId)) {
    return
  }
  const deltas = calculateDogeReplayFillBalanceDeltas({
    order,
    executedBaseQuantity,
    executedQuoteQuantity,
    commission,
  })
  state.baseBalanceFree = (deltas.isBuy ? addDecimal : subtractDecimal)({
    left: state.baseBalanceFree,
    right: deltas.base,
  })
  state.quoteBalanceFree = (deltas.isBuy ? subtractDecimal : addDecimal)({
    left: state.quoteBalanceFree,
    right: deltas.quote,
  })
  if (compareDecimal({
    left: state.baseBalanceFree,
    right: "0",
  }) < 0 || compareDecimal({
    left: state.quoteBalanceFree,
    right: "0",
  }) < 0) {
    throw new Error("Doge replay exchange balance became negative after a canonical fill.")
  }
  state.appliedFillIds.add(fillId)
}

export function createDogeReplayFilledCanonicalOrder({ order, executedBaseQuantity, timestamp }) {
  return new CanonicalOrder({
    clientOrderId: order.clientOrderId,
    brokerOrderId: order.brokerOrderId,
    market: order.market,
    side: order.side,
    type: order.type,
    limitPrice: order.limitPrice,
    originalQuantity: order.originalQuantity,
    executedQuantity: new Quantity({
      amount: executedBaseQuantity,
      asset: order.market.baseAsset,
    }),
    status: "FILLED",
    createdAt: order.createdAt,
    acknowledgedAt: order.acknowledgedAt,
    updatedAt: timestamp,
    completedAt: timestamp,
  });
}

export function createDogeReplayExecutionReport({
  state,
  order,
  price,
  tradeId,
  executedBaseQuantity,
  executedQuoteQuantity,
  commission,
  timestamp,
}) {
  return {
    eventType: "executionReport",
    executionType: "TRADE",
    executedOrder: {
      symbol: state.marketSymbol,
      id: order.brokerOrderId,
      clientOrderId: order.clientOrderId,
      type: order.type,
      side: order.side,
      quantity: executedBaseQuantity,
      executedQuantity: executedBaseQuantity,
      price: order.limitPrice.amount,
      status: "FILLED",
      createdAt: order.createdAt,
      updatedAt: timestamp,
    },
    fill: {
      symbol: state.marketSymbol,
      id: tradeId,
      orderId: order.brokerOrderId,
      side: order.side,
      commissionAmount: commission.commissionAmount,
      commissionAsset: commission.commissionAsset,
      isMaker: order.type === "LIMIT_MAKER",
      price,
      quantity: executedBaseQuantity,
      quoteQuantity: executedQuoteQuantity,
      time: timestamp,
    },
  };
}

export async function publishDogeReplayFullOrderFill({
  state,
  order,
  price,
  tradeId,
  commissionAmount,
  commissionAsset,
  timestamp = Date.now(),
}) {
  const executedBaseQuantity = order.originalQuantity.amount;
  const executedQuoteQuantity = multiplyDecimal({
    left: price,
    right: executedBaseQuantity,
  });
  const commission = createDogeReplayCommission({
    state,
    order,
    executedBaseQuantity,
    executedQuoteQuantity,
    commissionAmount,
    commissionAsset,
  });
  applyDogeReplayFillToAccountBalances({
    state,
    order,
    tradeId,
    executedBaseQuantity,
    executedQuoteQuantity,
    commission,
  });
  const filledOrder = createDogeReplayFilledCanonicalOrder({
    order,
    executedBaseQuantity,
    timestamp,
  });
  state.exchangeOpenOrders.delete(order.clientOrderId);
  state.exchangeOrderHistory.set(order.brokerOrderId, filledOrder);
  return state.publishUserDataEvent({
    event: createDogeReplayExecutionReport({
      state,
      order,
      price,
      tradeId,
      executedBaseQuantity,
      executedQuoteQuantity,
      commission,
      timestamp,
    }),
  });
}

export function createDogeReplayOrderSnapshot({
  order,
  cumulativeExecutedQuantity,
  timestamp,
}) {
  const status = cumulativeExecutedQuantity === order.originalQuantity.amount
    ? "FILLED"
    : "PARTIALLY_FILLED"
  return new CanonicalOrder({
    clientOrderId: order.clientOrderId,
    brokerOrderId: order.brokerOrderId,
    market: order.market,
    side: order.side,
    type: order.type,
    limitPrice: order.limitPrice,
    originalQuantity: order.originalQuantity,
    executedQuantity: new Quantity({
      amount: cumulativeExecutedQuantity,
      asset: order.market.baseAsset,
    }),
    status,
    createdAt: order.createdAt,
    acknowledgedAt: order.acknowledgedAt,
    updatedAt: timestamp,
    ...(status === "FILLED" ? { completedAt: timestamp } : {}),
  })
}

export function createDogeReplayOrderExecutionReport({
  state,
  order,
  price,
  tradeId,
  fillQuantity,
  cumulativeExecutedQuantity,
  quoteQuantity,
  commission,
  orderStatus,
  timestamp,
}) {
  return {
    eventType: "executionReport",
    executionType: "TRADE",
    executedOrder: {
      symbol: state.marketSymbol,
      id: order.brokerOrderId,
      clientOrderId: order.clientOrderId,
      type: order.type,
      side: order.side,
      quantity: order.originalQuantity.amount,
      executedQuantity: cumulativeExecutedQuantity,
      price: order.limitPrice.amount,
      status: orderStatus,
      createdAt: order.createdAt,
      updatedAt: timestamp,
    },
    fill: {
      symbol: state.marketSymbol,
      id: tradeId,
      orderId: order.brokerOrderId,
      side: order.side,
      commissionAmount: commission.commissionAmount,
      commissionAsset: commission.commissionAsset,
      isMaker: order.type === "LIMIT_MAKER",
      price,
      quantity: fillQuantity,
      quoteQuantity,
      time: timestamp,
    },
  }
}

export function shouldReplaceDogeReplayOrderSnapshot({ currentOrder, nextOrder }) {
  if (!currentOrder) {
    return true;
  }
  const executionProgress = compareDecimal({
    left: nextOrder.executedQuantity.amount,
    right: currentOrder.executedQuantity.amount,
  });
  if (executionProgress !== 0) {
    return executionProgress > 0;
  }
  if (currentOrder.status === "FILLED" && nextOrder.status !== "FILLED") {
    return false;
  }
  return nextOrder.updatedAt >= currentOrder.updatedAt;
}

export function updateDogeReplayOrderState({
  state,
  order,
  cumulativeExecutedQuantity,
  timestamp,
}) {
  const updatedOrder = createDogeReplayOrderSnapshot({
    order,
    cumulativeExecutedQuantity,
    timestamp,
  })
  const currentOrder = state.exchangeOrderHistory.get(order.brokerOrderId)
  if (shouldReplaceDogeReplayOrderSnapshot({
    currentOrder,
    nextOrder: updatedOrder,
  })) {
    state.exchangeOrderHistory.set(order.brokerOrderId, updatedOrder)
  }
  const authoritativeOrder = state.exchangeOrderHistory.get(order.brokerOrderId)
  if (authoritativeOrder.status === "FILLED") {
    state.exchangeOpenOrders.delete(order.clientOrderId)
  } else {
    state.exchangeOpenOrders.set(order.clientOrderId, authoritativeOrder)
  }
  return authoritativeOrder
}

export async function publishDogeReplayOrderFill({
  state,
  order,
  price,
  tradeId,
  fillQuantity,
  cumulativeExecutedQuantity,
  quoteQuantity,
  commissionAmount,
  commissionAsset,
  timestamp = Date.now(),
}) {
  const orderStatus = cumulativeExecutedQuantity === order.originalQuantity.amount
    ? "FILLED" : "PARTIALLY_FILLED";
  const normalizedQuoteQuantity = quoteQuantity ?? multiplyDecimal({
    left: price,
    right: fillQuantity,
  });
  const commission = createDogeReplayCommission({
    state,
    order,
    executedBaseQuantity: fillQuantity,
    executedQuoteQuantity: normalizedQuoteQuantity,
    commissionAmount,
    commissionAsset,
  });
  applyDogeReplayFillToAccountBalances({
    state,
    order,
    tradeId,
    executedBaseQuantity: fillQuantity,
    executedQuoteQuantity: normalizedQuoteQuantity,
    commission,
  });
  updateDogeReplayOrderState({
    state,
    order,
    cumulativeExecutedQuantity,
    timestamp,
  })
  return state.publishUserDataEvent({
    event: createDogeReplayOrderExecutionReport({
      state,
      order,
      price,
      tradeId,
      fillQuantity,
      cumulativeExecutedQuantity,
      quoteQuantity: normalizedQuoteQuantity,
      commission,
      orderStatus,
      timestamp,
    }),
  });
}

