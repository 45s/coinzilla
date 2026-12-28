const MAX_SHUTDOWN_DIAGNOSTIC_MARKETS = 50
const MAX_SHUTDOWN_DIAGNOSTIC_BLOCKERS = 10
const MAX_SHUTDOWN_DIAGNOSTIC_ORDERS = 10
const MAX_SHUTDOWN_DIAGNOSTIC_TEXT_LENGTH = 240
const MAX_SHUTDOWN_DIAGNOSTIC_DETAIL_DEPTH = 5
const MAX_SHUTDOWN_DIAGNOSTIC_DETAIL_ITEMS = 10
const MAX_SHUTDOWN_DIAGNOSTIC_DETAIL_PROPERTIES = 40
const SENSITIVE_DIAGNOSTIC_KEY_PATTERN = /(api.?key|secret|token|password|authorization|cookie|credential|private.?key|signing.?key)/i

function summarizeDiagnosticText(value) {
  if (value === undefined || value === null) {
    return undefined
  }
  return String(value)
    .replace(
      /(api.?key|secret|token|password|authorization|cookie|credential|private.?key|signing.?key)\s*[:=]\s*([^\s,;]+)/gi,
      "$1=[REDACTED]",
    )
    .slice(0, MAX_SHUTDOWN_DIAGNOSTIC_TEXT_LENGTH)
}

function summarizeDiagnosticTextWithLimit({ value, maxLength } = {}) {
  if (value === undefined || value === null) {
    return undefined
  }
  return String(value).slice(0, maxLength)
}

function summarizeDiagnosticValue({ value, depth = 0 } = {}) {
  if (value === undefined) {
    return undefined
  }
  if (depth >= MAX_SHUTDOWN_DIAGNOSTIC_DETAIL_DEPTH) {
    return "[DIAGNOSTIC_DEPTH_LIMIT]"
  }
  if (value === null || typeof value === "boolean" || typeof value === "number") {
    return value
  }
  if (typeof value === "string") {
    return summarizeDiagnosticText(value)
  }
  if (Array.isArray(value)) {
    return value.slice(0, MAX_SHUTDOWN_DIAGNOSTIC_DETAIL_ITEMS)
      .map((entry) => summarizeDiagnosticValue({
        value: entry,
        depth: depth + 1,
      }))
  }
  if (typeof value !== "object") {
    return summarizeDiagnosticText(value)
  }
  return Object.fromEntries(Object.entries(value)
    .filter(([key]) => !SENSITIVE_DIAGNOSTIC_KEY_PATTERN.test(key))
    .slice(0, MAX_SHUTDOWN_DIAGNOSTIC_DETAIL_PROPERTIES)
    .map(([key, entry]) => [
      key,
      summarizeDiagnosticValue({
        value: entry,
        depth: depth + 1,
      }),
    ])
    .filter(([, entry]) => entry !== undefined))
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
      nestedError: summarizeDiagnosticNestedError({ error: nestedError }),
    }),
    ...(market.marketSafetyDiagnostics === undefined ? {} : {
      marketSafetyDiagnostics: summarizeDiagnosticValue({ value: market.marketSafetyDiagnostics }),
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
      error: summarizeDiagnosticNestedError({ error: snapshot.error }),
    }),
    ...(markets === undefined ? {} : {
      marketCount: markets.length,
      markets: markets.slice(0, MAX_SHUTDOWN_DIAGNOSTIC_MARKETS)
        .map(summarizeDiagnosticMarket),
      marketsTruncated: markets.length > MAX_SHUTDOWN_DIAGNOSTIC_MARKETS,
    }),
  }
}

function summarizeDiagnosticNestedError({ error, depth = 0 } = {}) {
  if (!error || typeof error !== "object") {
    return summarizeDiagnosticText(error)
  }
  if (depth >= 3) {
    return { truncated: true }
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
    ...(error.reason === undefined ? {} : {
      reason: summarizeDiagnosticText(error.reason),
    }),
    ...(typeof error.retryable === "boolean" ? { retryable: error.retryable } : {}),
    ...(Number.isFinite(error.timeoutMs) ? { timeoutMs: error.timeoutMs } : {}),
    ...(error.context === undefined ? {} : {
      context: summarizeDiagnosticValue({ value: error.context }),
    }),
    ...(error.cause === undefined ? {} : {
      cause: summarizeDiagnosticNestedError({
        error: error.cause,
        depth: depth + 1,
      }),
    }),
  }
}

function summarizeStrategyShutdownFailure(error) {
  return {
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
    ...(error.message === undefined ? {} : {
      failureMessage: summarizeDiagnosticText(error.message),
    }),
    pendingOperation: error.pendingOperation === true,
    ...(Number.isFinite(error.elapsedMs)
      ? { operationElapsedMs: error.elapsedMs }
      : {}),
    ...(error.reason === undefined ? {} : {
      failureReason: summarizeDiagnosticText(error.reason),
    }),
    ...(typeof error.retryable === "boolean"
      ? { retryable: error.retryable }
      : {}),
    ...(Number.isFinite(error.timeoutMs)
      ? { failureTimeoutMs: error.timeoutMs }
      : {}),
    ...(error.operation === undefined ? {} : {
      operation: summarizeDiagnosticTextWithLimit({
        value: error.operation,
        maxLength: 100,
      }),
    }),
    ...(error.context === undefined ? {} : {
      failureContext: summarizeDiagnosticValue({
        value: error.context,
      }),
    }),
    ...(error.cause === undefined ? {} : {
      cause: summarizeDiagnosticNestedError({
        error: error.cause,
      }),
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
    ...(error ? summarizeStrategyShutdownFailure(error) : {}),
    ...(safetySnapshot === undefined ? {} : {
      safetySnapshot: summarizeStrategySafetySnapshot(safetySnapshot),
    }),
  }
}

export function logStrategyShutdownDiagnostic(options = {}) {
  let record
  try {
    record = createStrategyShutdownDiagnosticRecord(options)
  } catch {
    // Diagnostic projection is best-effort and cannot affect safety proof.
    return
  }
  try {
    options.logger?.debug?.(record)
  } catch {
    // Debug diagnostics are best-effort and cannot affect safety proof.
  }
  if (!["FAILED", "TIMED_OUT", "BLOCKED", "REJECTED", "ABORTED"].includes(options.status)) {
    return
  }
  try {
    const failureLogger = typeof options.logger?.warn === "function"
      ? options.logger.warn
      : options.logger?.error
    failureLogger?.call(options.logger, record)
  } catch {
    // Operator-visible diagnostics are best-effort and cannot affect shutdown.
  }
}

