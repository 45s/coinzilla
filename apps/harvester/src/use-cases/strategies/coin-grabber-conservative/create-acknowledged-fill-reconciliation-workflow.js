import { CanonicalOrder, Fill, Quantity } from "@coinzilla/entities"
import { addDecimal, compareDecimal, toResult } from "@coinzilla/utils"

function getAcknowledgedFillIdentityFailure({ order, fill }) {
  const identityMatches = fill instanceof Fill &&
    fill.market.id === order.market.id &&
    fill.side === order.side &&
    fill.brokerOrderId === order.brokerOrderId &&
    (fill.clientOrderId === undefined || fill.clientOrderId === order.clientOrderId)
  if (identityMatches) {
    return null
  }
  return {
    ok: false,
    reason: "ACKNOWLEDGED_FILL_IDENTITY_MISMATCH",
    error: new Error("Execution history does not match the FILLED acknowledged order"),
  }
}

function getUniqueAcknowledgedFills({ order, fills }) {
  const fillsById = new Map()
  for (const fill of fills) {
    const identityFailure = getAcknowledgedFillIdentityFailure({
      order,
      fill,
    })
    if (identityFailure) {
      return identityFailure
    }
    const previous = fillsById.get(fill.id)
    if (previous && JSON.stringify(previous.value) !== JSON.stringify(fill.value)) {
      return {
        ok: false,
        reason: "ACKNOWLEDGED_FILL_HISTORY_CONFLICTING_DUPLICATE",
        error: new Error("Execution history contains conflicting records for the same fill ID"),
      }
    }
    if (!previous) {
      fillsById.set(fill.id, fill)
    }
  }
  const uniqueFills = [...fillsById.values()].sort((...entries) => {
    const [left, right] = entries
    if (
      left.executedAt !== undefined &&
      right.executedAt !== undefined &&
      left.executedAt !== right.executedAt
    ) {
      return left.executedAt - right.executedAt
    }
    return left.tradeId.localeCompare(right.tradeId)
  })
  return {
    ok: true,
    fills: uniqueFills,
  }
}

function inspectAcknowledgedFillHistory({ order, fills }) {
  const uniqueResult = getUniqueAcknowledgedFills({
    order,
    fills,
  })
  if (!uniqueResult.ok) {
    return uniqueResult
  }
  const reconciledQuantity = uniqueResult.fills.reduce((...entries) => {
    const [total, fill] = entries
    return addDecimal({
      left: total,
      right: fill.quantity.amount,
    })
  }, "0")
  const fillQuantityMatches = compareDecimal({
    left: reconciledQuantity,
    right: order.executedQuantity.amount,
  }) === 0
  const orderQuantityMatches = compareDecimal({
    left: order.executedQuantity.amount,
    right: order.originalQuantity.amount,
  }) === 0
  if (!fillQuantityMatches || !orderQuantityMatches) {
    return {
      ok: false,
      reason: "ACKNOWLEDGED_FILL_HISTORY_INCOMPLETE",
      error: new Error("Execution history does not fully reconcile with the FILLED acknowledged order quantity"),
    }
  }
  return uniqueResult
}

function createAcknowledgedExecutionOrder({ order, cumulativeQuantity, isFinalExecution }) {
  return new CanonicalOrder({
    clientOrderId: order.clientOrderId,
    brokerOrderId: order.brokerOrderId,
    market: order.market,
    side: order.side,
    type: order.type,
    limitPrice: order.limitPrice,
    originalQuantity: order.originalQuantity,
    executedQuantity: new Quantity({
      amount: cumulativeQuantity,
      asset: order.market.baseAsset,
    }),
    status: isFinalExecution ? "FILLED" : "PARTIALLY_FILLED",
    createdAt: order.createdAt,
    acknowledgedAt: order.acknowledgedAt,
    updatedAt: order.updatedAt,
    ...(isFinalExecution && order.completedAt !== undefined
      ? { completedAt: order.completedAt }
      : {}),
  })
}

async function applyAcknowledgedFillHistory({
  order,
  fills,
  processUserDataEventTransition,
  pause,
}) {
  let cumulativeQuantity = "0"
  for (const fill of fills) {
    cumulativeQuantity = addDecimal({
      left: cumulativeQuantity,
      right: fill.quantity.amount,
    })
    const isFinalExecution = compareDecimal({
      left: cumulativeQuantity,
      right: order.executedQuantity.amount,
    }) === 0
    const executionOrder = createAcknowledgedExecutionOrder({
      order,
      cumulativeQuantity,
      isFinalExecution,
    })
    const processed = await processUserDataEventTransition({
      event: {
        eventType: "executionReport",
        executionType: "TRADE",
        executedOrder: executionOrder,
        fill,
      },
    })
    if (!processed?.ok) {
      const error = processed?.errors?.[0] ?? new Error("Acknowledged order execution could not be applied")
      await pause({
        symbol: order.market.symbol,
        reason: "ACKNOWLEDGED_FILL_APPLICATION_FAILED",
        error,
      })
      return toResult({
        errors: processed?.errors ?? [error],
      })
    }
  }
  return toResult({
    data: {
      reconciled: true,
      fills: fills.length,
    },
  })
}

async function readAcknowledgedFillHistory({ broker, order, pause }) {
  if (typeof broker?.getFills !== "function") {
    const error = new TypeError("Acknowledged fill reconciliation requires broker.getFills")
    await pause({
      symbol: order.market.symbol,
      reason: "ACKNOWLEDGED_BUY_FILL_RECONCILIATION_FAILED",
      error,
    })
    return toResult({ error })
  }
  const fillsResult = await broker.getFills({
    symbol: order.market.symbol,
    orderId: order.brokerOrderId,
  })
  if (!fillsResult?.ok || !Array.isArray(fillsResult.data)) {
    const error = fillsResult?.errors?.[0] ?? new Error("Unable to retrieve executions for FILLED acknowledgement")
    await pause({
      symbol: order.market.symbol,
      reason: "ACKNOWLEDGED_BUY_FILL_RECONCILIATION_FAILED",
      error,
    })
    return toResult({
      error,
    })
  }
  const history = inspectAcknowledgedFillHistory({
    order,
    fills: fillsResult.data,
  })
  if (!history.ok) {
    await pause({
      symbol: order.market.symbol,
      reason: history.reason,
      error: history.error,
    })
    return toResult({
      error: history.error,
    })
  }
  return toResult({
    data: {
      fills: history.fills,
    },
  })
}

export function createAcknowledgedFillReconciliationWorkflow({
  broker,
  pause,
  processUserDataEventTransition: defaultProcessUserDataEventTransition,
  getProcessUserDataEventTransition,
} = {}) {
  if (typeof pause !== "function") {
    throw new TypeError("Acknowledged fill reconciliation requires a market pause capability")
  }
  return async function reconcileAcknowledgedFill({
    order,
    processUserDataEventTransition = defaultProcessUserDataEventTransition,
  } = {}) {
    if (order?.status !== "FILLED") {
      return toResult({
        data: {
          reconciled: false,
        },
      })
    }
    const historyResult = await readAcknowledgedFillHistory({
      broker,
      order,
      pause,
    })
    if (!historyResult.ok) {
      return historyResult
    }
    const processTransition = processUserDataEventTransition ??
      getProcessUserDataEventTransition?.()
    if (typeof processTransition !== "function") {
      const error = new TypeError("Acknowledged fill reconciliation requires a serialized user-data transition")
      await pause({
        symbol: order.market.symbol,
        reason: "ACKNOWLEDGED_FILL_APPLICATION_FAILED",
        error,
      })
      return toResult({
        error,
      })
    }
    return applyAcknowledgedFillHistory({
      order,
      fills: historyResult.data.fills,
      processUserDataEventTransition: processTransition,
      pause,
    })
  }
}
