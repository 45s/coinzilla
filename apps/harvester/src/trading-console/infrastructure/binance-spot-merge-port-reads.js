import {
  logPortStage,
  mapMarketRules,
  resultData,
  resultFailure,
  withAccountScope,
} from "./binance-spot-merge-port-protocol.js"

function normalizeManualOrders({ result, identity, symbolsByOrderId }) {
  if (result.ok !== true || !Array.isArray(result.data)) {
    return result.ok === false
      ? result
      : resultFailure({
        code: "BINANCE_SPOT_MERGE_PROVIDER_READ_FAILED",
        message: "Binance manual open-order response was not an array.",
      })
  }
  const seen = new Set()
  const orders = []
  for (const order of result.data) {
    if (seen.has(order.brokerOrderId)) {
      return resultFailure({
        code: "TRADING_CONSOLE_MERGE_PREFLIGHT_INVALID",
        message: "Binance returned duplicate manual order identities.",
      })
    }
    seen.add(order.brokerOrderId)
    symbolsByOrderId.set(order.brokerOrderId, order.symbol)
    orders.push(withAccountScope({
      order,
      identity,
    }))
  }
  return {
    ok: true,
    data: orders,
  }
}

function createListMergeableOrders({ broker, identity, symbolsByOrderId, logger }) {
  return async function listMergeableOrders({ symbol } = {}) {
    if (typeof symbol !== "string" || !symbol.trim()) {
      return resultFailure({
        code: "TRADING_CONSOLE_MERGE_SELECTION_INVALID",
        message: "A Binance symbol is required to read manual open orders.",
      })
    }
    const startedAt = Date.now()
    logPortStage({
      logger,
      identity,
      stage: "manual-open-orders.read",
      status: "started",
      details: { symbol },
    })
    const result = resultData({
      result: await broker.getManualOpenOrders({ symbol }),
      operation: "manual open-order read",
    })
    const normalized = normalizeManualOrders({
      result,
      identity,
      symbolsByOrderId,
    })
    logPortStage({
      logger,
      identity,
      stage: "manual-open-orders.read",
      status: normalized.ok === true ? "completed" : "failed",
      details: {
        symbol,
        orderCount: normalized.data?.length ?? null,
        errorCode: normalized.errors?.[0]?.code,
        durationMs: Date.now() - startedAt,
      },
    })
    return normalized
  }
}

async function readAccountOpenOrders({ broker }) {
  return resultData({
    result: await broker.getOpenOrders({}),
    operation: "account-wide open-order read",
  })
}

function indexAccountOpenOrders({ snapshot, sourceOrderIds, symbolsByOrderId }) {
  if (snapshot.ok !== true || !Array.isArray(snapshot.data)) {
    return snapshot.ok === false
      ? snapshot
      : resultFailure({
        code: "TRADING_CONSOLE_MERGE_PREFLIGHT_FAILED",
        message: "Binance account-wide open orders could not be verified.",
      })
  }
  for (const order of snapshot.data) {
    if (typeof order?.id === "string" && typeof order?.symbol === "string") {
      symbolsByOrderId.set(order.id, order.symbol)
    }
  }
  const unresolved = sourceOrderIds.filter(orderId => !symbolsByOrderId.has(orderId))
  if (unresolved.length > 0) {
    return resultFailure({
      code: "TRADING_CONSOLE_MERGE_SOURCE_ORDERS_CHANGED",
      message: "At least one selected Binance order is no longer present in the authoritative open-order snapshot.",
    })
  }
  return {
    ok: true,
    data: snapshot.data.length,
  }
}

function createResolveSymbols({ broker, identity, symbolsByOrderId, logger }) {
  return async function resolveSymbols(sourceOrderIds) {
    const missing = sourceOrderIds.filter(orderId => !symbolsByOrderId.has(orderId))
    if (missing.length === 0) {
      return { ok: true }
    }
    const startedAt = Date.now()
    logPortStage({
      logger,
      identity,
      stage: "account-open-orders.read",
      status: "started",
      details: {
        sourceOrderIds,
        unresolvedOrderCount: missing.length,
      },
    })
    const snapshot = await readAccountOpenOrders({ broker })
    const indexed = indexAccountOpenOrders({
      snapshot,
      sourceOrderIds,
      symbolsByOrderId,
    })
    let status = "completed"
    if (indexed.ok !== true) {
      status = indexed.errors?.[0]?.code === "TRADING_CONSOLE_MERGE_SOURCE_ORDERS_CHANGED"
        ? "blocked"
        : "failed"
    }
    logPortStage({
      logger,
      identity,
      stage: "account-open-orders.read",
      status,
      details: {
        sourceOrderIds,
        snapshotOrderCount: indexed.data ?? null,
        errorCode: indexed.errors?.[0]?.code,
        durationMs: Date.now() - startedAt,
      },
    })
    return indexed
  }
}

function detailReadStage(phase) {
  if (phase === "preflight.re-read") {
    return "preflight.order.detail-read"
  }
  if (phase === "cancellation.readback") {
    return "source-cancellation.readback"
  }
  return "source-order.detail-read"
}

function unavailableOrderRead({ result, identity, logger, symbol, brokerOrderId, stage, startedAt }) {
  const notFound = result.ok === true
  logPortStage({
    logger,
    identity,
    stage,
    status: notFound ? "blocked" : "failed",
    details: {
      symbol,
      brokerOrderId,
      reasonCode: notFound ? "ORDER_NOT_FOUND" : undefined,
      errorCode: result.errors?.[0]?.code,
      durationMs: Date.now() - startedAt,
    },
  })
  return notFound
    ? resultFailure({
      code: "TRADING_CONSOLE_MERGE_SOURCE_ORDERS_CHANGED",
      message: ["Binance order ", brokerOrderId, " is no longer available for authoritative verification."].join(""),
    })
    : result
}

async function readOneOrder({ broker, identity, logger, symbol, brokerOrderId, phase }) {
  const startedAt = Date.now()
  const stage = detailReadStage(phase)
  logPortStage({
    logger,
    identity,
    stage,
    status: "started",
    details: {
      symbol,
      brokerOrderId,
    },
  })
  const result = resultData({
    result: await broker.getManualOrder({
      symbol,
      orderId: brokerOrderId,
    }),
    operation: "manual order detail read",
  })
  if (result.ok !== true || !result.data) {
    return unavailableOrderRead({
      result,
      identity,
      logger,
      symbol,
      brokerOrderId,
      stage,
      startedAt,
    })
  }
  logPortStage({
    logger,
    identity,
    stage,
    status: "completed",
    details: {
      symbol,
      brokerOrderId,
      durationMs: Date.now() - startedAt,
    },
  })
  return {
    ok: true,
    data: withAccountScope({
      order: result.data,
      identity,
    }),
  }
}

async function readOrderDetails({ broker, identity, logger, sourceOrderIds, symbolsByOrderId, phase }) {
  const orders = []
  for (const brokerOrderId of sourceOrderIds) {
    const symbol = symbolsByOrderId.get(brokerOrderId)
    const result = await readOneOrder({
      broker,
      identity,
      logger,
      symbol,
      brokerOrderId,
      phase,
    })
    if (result.ok !== true) {
      return result
    }
    orders.push(result.data)
  }
  return {
    ok: true,
    data: orders,
  }
}

function logReadOrdersResult({ logger, identity, phase, result, sourceOrderIds, startedAt }) {
  let status = "failed"
  if (result.ok === true) {
    status = "completed"
  } else if (result.errors?.[0]?.code === "TRADING_CONSOLE_MERGE_SOURCE_ORDERS_CHANGED") {
    status = "blocked"
  }
  logPortStage({
    logger,
    identity,
    stage: phase,
    status,
    details: {
      sourceOrderIds,
      sourceOrderCount: result.data?.length ?? null,
      errorCode: result.errors?.[0]?.code,
      durationMs: Date.now() - startedAt,
    },
  })
}

function createReadOrders({
  broker,
  identity,
  symbolsByOrderId,
  logger,
  resolveSymbols,
  readState,
}) {
  return async function readOrders({ sourceOrderIds } = {}) {
    if (!Array.isArray(sourceOrderIds) || sourceOrderIds.length < 1) {
      return resultFailure({
        code: "TRADING_CONSOLE_MERGE_SELECTION_INVALID",
        message: "At least one Binance order ID is required for an authoritative read.",
      })
    }
    const startedAt = Date.now()
    const readIndex = readState.count
    readState.count += 1
    let phase = "cancellation.readback"
    if (readIndex === 0) {
      phase = "source-orders.read"
    } else if (readIndex === 1) {
      phase = "preflight.re-read"
    }
    logPortStage({
      logger,
      identity,
      stage: phase,
      status: "started",
      details: {
        sourceOrderIds,
        sourceOrderCount: sourceOrderIds.length,
      },
    })
    const resolved = await resolveSymbols(sourceOrderIds)
    const result = resolved.ok === true
      ? await readOrderDetails({
        broker,
        identity,
        logger,
        sourceOrderIds,
        symbolsByOrderId,
        phase,
      })
      : resolved
    logReadOrdersResult({
      logger,
      identity,
      phase,
      result,
      sourceOrderIds,
      startedAt,
    })
    return result
  }
}

function createReadMarketRules({ broker, identity, logger }) {
  return async function readMarketRules({ symbol, side } = {}) {
    const startedAt = Date.now()
    logPortStage({
      logger,
      identity,
      stage: "market-rules.snapshot",
      status: "started",
      details: {
        symbol,
        side,
      },
    })
    const [result, boundsResult] = await Promise.all([
      broker.getManualMarketRules({ symbol }),
      broker.getOrderPriceBounds({
        symbol,
        side,
      }),
    ])
    const mapped = mapMarketRules({
      result,
      boundsResult,
      symbol,
      side,
    })
    logPortStage({
      logger,
      identity,
      stage: "market-rules.snapshot",
      status: mapped.ok === true ? "completed" : "failed",
      details: {
        symbol,
        side,
        dynamicPriceBoundsStatus: boundsResult?.data?.status ?? "UNAVAILABLE",
        unvalidatedConstraintCount: result?.data?.unvalidatedConstraints?.length ?? null,
        errorCode: mapped.errors?.[0]?.code,
        durationMs: Date.now() - startedAt,
      },
    })
    return mapped
  }
}

export function createBinanceSpotMergeReadMethods({
  broker,
  identity,
  symbolsByOrderId,
  logger,
}) {
  const readState = { count: 0 }
  const resolveSymbols = createResolveSymbols({
    broker,
    identity,
    symbolsByOrderId,
    logger,
  })
  return {
    listMergeableOrders: createListMergeableOrders({
      broker,
      identity,
      symbolsByOrderId,
      logger,
    }),
    readOrders: createReadOrders({
      broker,
      identity,
      symbolsByOrderId,
      logger,
      resolveSymbols,
      readState,
    }),
    readMarketRules: createReadMarketRules({
      broker,
      identity,
      logger,
    }),
  }
}
