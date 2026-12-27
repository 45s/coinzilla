const MAX_SHUTDOWN_DIAGNOSTIC_MARKETS = 50
const MAX_SHUTDOWN_DIAGNOSTIC_BLOCKERS = 10
const MAX_SHUTDOWN_DIAGNOSTIC_ORDERS = 10
const MAX_SHUTDOWN_DIAGNOSTIC_TEXT_LENGTH = 240

function summarizeDiagnosticText(value) {
  if (value === undefined || value === null) {
    return undefined
  }
  return String(value).slice(0, MAX_SHUTDOWN_DIAGNOSTIC_TEXT_LENGTH)
}

function summarizeDiagnosticTextWithLimit({ value, maxLength } = {}) {
  if (value === undefined || value === null) {
    return undefined
  }
  return String(value).slice(0, maxLength)
}

function summarizeDiagnosticBlocker(blocker) {
  if (typeof blocker !== "object" || blocker === null) {
    return summarizeDiagnosticText(blocker)
  }
  return {
    ...(blocker.code === undefined ? {} : {
      code: summarizeDiagnosticTextWithLimit({
        value: blocker.code,
        maxLength: 100,
      }),
    }),
    ...(blocker.message === undefined ? {} : {
      message: summarizeDiagnosticText(blocker.message),
    }),
  }
}

function summarizeDiagnosticOrder(order) {
  if (!order || typeof order !== "object") {
    return summarizeDiagnosticText(order)
  }
  return {
    ...(order.clientOrderId === undefined ? {} : {
      clientOrderId: summarizeDiagnosticTextWithLimit({
        value: order.clientOrderId,
        maxLength: 100,
      }),
    }),
    ...(order.brokerOrderId === undefined ? {} : {
      brokerOrderId: summarizeDiagnosticTextWithLimit({
        value: order.brokerOrderId,
        maxLength: 100,
      }),
    }),
    ...(order.side === undefined ? {} : {
      side: summarizeDiagnosticTextWithLimit({
        value: order.side,
        maxLength: 20,
      }),
    }),
    ...(order.status === undefined ? {} : {
      status: summarizeDiagnosticTextWithLimit({
        value: order.status,
        maxLength: 40,
      }),
    }),
    ...(order.remainingQuantity === undefined ? {} : {
      remainingQuantity: summarizeDiagnosticTextWithLimit({
        value: order.remainingQuantity,
        maxLength: 80,
      }),
    }),
  }
}

function summarizeDiagnosticMarket(market) {
  if (!market || typeof market !== "object") {
    return summarizeDiagnosticText(market)
  }
  const blockers = Array.isArray(market.blockers) ? market.blockers : []
  const pendingOrders = Array.isArray(market.pendingOrders) ? market.pendingOrders : []
  const { nestedError } = market
  return {
    ...(market.symbol === undefined ? {} : {
      symbol: summarizeDiagnosticTextWithLimit({
        value: market.symbol,
        maxLength: 40,
      }),
    }),
    ...(market.status === undefined ? {} : {
      status: summarizeDiagnosticTextWithLimit({
        value: market.status,
        maxLength: 40,
      }),
    }),
    ...(market.lastSuccessfulStep === undefined ? {} : {
      lastSuccessfulStep: summarizeDiagnosticTextWithLimit({
        value: market.lastSuccessfulStep,
        maxLength: 100,
      }),
    }),
    ...(market.currentOperation === undefined ? {} : {
      currentOperation: summarizeDiagnosticTextWithLimit({
        value: market.currentOperation,
        maxLength: 100,
      }),
    }),
    ...(market.operationStatus === undefined ? {} : {
      operationStatus: summarizeDiagnosticTextWithLimit({
        value: market.operationStatus,
        maxLength: 40,
      }),
    }),
    blockerCount: blockers.length,
    blockers: blockers.slice(0, MAX_SHUTDOWN_DIAGNOSTIC_BLOCKERS)
      .map(summarizeDiagnosticBlocker),
    blockersTruncated: blockers.length > MAX_SHUTDOWN_DIAGNOSTIC_BLOCKERS,
    pendingOrderCount: pendingOrders.length,
    pendingOrders: pendingOrders.slice(0, MAX_SHUTDOWN_DIAGNOSTIC_ORDERS)
      .map(summarizeDiagnosticOrder),
    pendingOrdersTruncated: pendingOrders.length > MAX_SHUTDOWN_DIAGNOSTIC_ORDERS,
    ...(nestedError === undefined ? {} : {
      nestedError: summarizeDiagnosticNestedError(nestedError),
    }),
  }
}

function summarizeStrategySafetySnapshot(snapshot) {
  if (!snapshot || typeof snapshot !== "object") {
    return summarizeDiagnosticText(snapshot)
  }
  let markets
  if (Array.isArray(snapshot)) {
    markets = snapshot
  } else {
    const { markets: snapshotMarkets } = snapshot
    if (Array.isArray(snapshotMarkets)) {
      markets = snapshotMarkets
    }
  }
  return {
    ...(!Array.isArray(snapshot) && snapshot.status !== undefined
      ? {
        status: summarizeDiagnosticTextWithLimit({
          value: snapshot.status,
          maxLength: 40,
        }),
      }
      : {}),
    ...(!Array.isArray(snapshot) && Number.isFinite(snapshot.revision)
      ? { revision: snapshot.revision }
      : {}),
    ...(snapshot.error === undefined ? {} : {
      error: summarizeDiagnosticNestedError(snapshot.error),
    }),
    ...(markets === undefined ? {} : {
      marketCount: markets.length,
      markets: markets.slice(0, MAX_SHUTDOWN_DIAGNOSTIC_MARKETS)
        .map(summarizeDiagnosticMarket),
      marketsTruncated: markets.length > MAX_SHUTDOWN_DIAGNOSTIC_MARKETS,
    }),
  }
}

function summarizeDiagnosticNestedError(error) {
  if (!error || typeof error !== "object") {
    return summarizeDiagnosticText(error)
  }
  return {
    ...(error.name === undefined ? {} : {
      name: summarizeDiagnosticTextWithLimit({
        value: error.name,
        maxLength: 80,
      }),
    }),
    ...(error.code === undefined ? {} : {
      code: summarizeDiagnosticTextWithLimit({
        value: error.code,
        maxLength: 100,
      }),
    }),
    ...(error.message === undefined ? {} : {
      message: summarizeDiagnosticText(error.message),
    }),
  }
}

export function createStrategyShutdownDiagnosticRecord({
  shutdownCorrelationId,
  diagnosticEvent,
  participant,
  status,
  startedAt,
  timeoutMs,
  error,
  safetySnapshot,
  now = Date.now,
} = {}) {
  return {
      message: "Harvester strategy shutdown participant diagnostic",
      diagnosticArea: "HARVESTER_STRATEGY_SHUTDOWN",
      diagnosticEvent,
      shutdownCorrelationId,
      strategyId: participant?.strategyId ?? error?.strategyId ?? "UNKNOWN_STRATEGY",
      status,
      ...(startedAt === undefined ? {} : {
        startedAt,
        elapsedMs: Math.max(0, now() - startedAt),
      }),
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
      ...(error ? {
        failureCode: summarizeDiagnosticTextWithLimit({
          value: error.code,
          maxLength: 100,
        }) ?? null,
        failureName: summarizeDiagnosticTextWithLimit({
          value: error.name ?? "Error",
          maxLength: 80,
        }),
        failureStatus: summarizeDiagnosticTextWithLimit({
          value: error.status,
          maxLength: 40,
        }) ?? null,
        pendingOperation: error.pendingOperation === true,
        ...(Number.isFinite(error.elapsedMs)
          ? { operationElapsedMs: error.elapsedMs }
          : {}),
      } : {}),
      ...(safetySnapshot === undefined ? {} : {
        safetySnapshot: summarizeStrategySafetySnapshot(safetySnapshot),
      }),
  }
}

export function logStrategyShutdownDiagnostic(options = {}) {
  try {
    options.logger?.debug?.(createStrategyShutdownDiagnosticRecord(options))
  } catch {
    // Participant diagnostics must never affect safety proof or shutdown.
  }
}

