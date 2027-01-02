const SHUTDOWN_ERROR_MESSAGE_LIMIT = 2048
const SHUTDOWN_ERROR_STACK_LIMIT = 8192
const SHUTDOWN_ERROR_CAUSE_DEPTH_LIMIT = 3
const SHUTDOWN_DIAGNOSTIC_DEPTH_LIMIT = 6
const SHUTDOWN_DIAGNOSTIC_ARRAY_LIMIT = 50
const SHUTDOWN_DIAGNOSTIC_STRING_LIMIT = 4096
const SENSITIVE_DIAGNOSTIC_KEY = /(api.?key|secret|password|authorization|access.?token|refresh.?token|signature|credential|private.?key)/i

function summarizeShutdownDiagnosticValue(value, depth = 0) {
  if (value === null || typeof value === "boolean" || typeof value === "number") return value
  if (typeof value === "string") return value.slice(0, SHUTDOWN_DIAGNOSTIC_STRING_LIMIT)
  if (typeof value === "bigint") return value.toString()
  if (value instanceof Error) return summarizeShutdownError({ error: value, depth: 0 })
  if (typeof value !== "object") return String(value)
  if (depth >= SHUTDOWN_DIAGNOSTIC_DEPTH_LIMIT) return "[MAX_DEPTH]"
  if (Array.isArray(value)) {
    const items = value.slice(0, SHUTDOWN_DIAGNOSTIC_ARRAY_LIMIT).map((item) =>
      summarizeShutdownDiagnosticValue(item, depth + 1))
    if (value.length > SHUTDOWN_DIAGNOSTIC_ARRAY_LIMIT) items.push(`[TRUNCATED ${value.length - SHUTDOWN_DIAGNOSTIC_ARRAY_LIMIT} ITEMS]`)
    return items
  }
  const summary = {}
  for (const [key, entry] of Object.entries(value).slice(0, SHUTDOWN_DIAGNOSTIC_ARRAY_LIMIT)) {
    if (SENSITIVE_DIAGNOSTIC_KEY.test(key)) {
      summary[key] = "[REDACTED]"
    } else if (typeof entry !== "function" && entry !== undefined) {
      summary[key] = summarizeShutdownDiagnosticValue(entry, depth + 1)
    }
  }
  return summary
}

function addStringOrderField({ summary, order, field, value = order?.[field] }) {
  if (typeof value === "string") {
    summary[field] = value
  }
}
function addQuantityOrderField({ summary, order, field }) {
  const amount = order?.[field]?.amount
  if (amount !== undefined) {
    summary[field] = amount
  }
}
function summarizeUnresolvedOrder(order) {
  const summary = {}
  addStringOrderField({
    summary,
    order,
    field: "symbol",
    value: order?.market?.symbol ?? order?.symbol,
  })
  for (const field of ["side", "clientOrderId", "brokerOrderId", "status"]) {
    addStringOrderField({ summary,
      order,
      field })
  }
  for (const field of ["executedQuantity", "originalQuantity"]) {
    addQuantityOrderField({ summary,
      order,
      field })
  }
  return summary
}
function getShutdownErrorMessage(error) {
  if (typeof error?.message === "string") {
    return error.message
  }
  return typeof error === "string" ? error : undefined
}
function summarizeShutdownErrorCause({ error, depth }) {
  if (depth >= SHUTDOWN_ERROR_CAUSE_DEPTH_LIMIT || error?.cause === undefined) {
    return undefined
  }
  return summarizeShutdownError({
    error: error.cause,
    depth: depth + 1,
  })
}
function summarizeShutdownMarket(market) {
  const summary = {}
  addStringOrderField({
    summary,
    order: market,
    field: "symbol",
  })
  if (Array.isArray(market?.blockers)) {
    summary.blockers = market.blockers
      .filter((blocker) => typeof blocker === "string")
      .slice(0, 20)
  }
  if (market?.marketSafetyDiagnostics &&
      typeof market.marketSafetyDiagnostics === "object" &&
      !Array.isArray(market.marketSafetyDiagnostics)) {
    summary.marketSafetyDiagnostics = summarizeShutdownDiagnosticValue(market.marketSafetyDiagnostics)
  }
  for (const field of ["shutdownSafetyRevision", "marketRevision"]) {
    if (Number.isSafeInteger(market?.[field]) && market[field] >= 0) {
      summary[field] = market[field]
    }
  }
  if (market?.failure && typeof market.failure === "object" &&
      !Array.isArray(market.failure)) {
    summary.failure = summarizeShutdownDiagnosticValue(market.failure)
  }
  return summary
}

function summarizeShutdownDiagnostics(diagnostics) {
  if (!diagnostics || typeof diagnostics !== "object" || Array.isArray(diagnostics)) {
    return undefined
  }
  const summary = {}
  addStringOrderField({
    summary,
    order: diagnostics,
    field: "strategyId",
  })
  for (const field of ["participantId", "status", "reason", "reasonCode", "failureCode", "failureReason", "expectedState", "actualState", "revision", "shutdownSafetyRevision"]) {
    if (diagnostics[field] !== undefined) summary[field] = summarizeShutdownDiagnosticValue(diagnostics[field])
  }
  if (Array.isArray(diagnostics.blockers)) {
    summary.blockers = summarizeShutdownDiagnosticValue(diagnostics.blockers)
  }
  if (Array.isArray(diagnostics.markets)) {
    summary.markets = diagnostics.markets.slice(0, 20).map(summarizeShutdownMarket)
    if (diagnostics.markets.length > 20) {
      summary.truncatedMarketCount = diagnostics.markets.length - 20
    }
  }
  for (const field of ["strategyBlockers", "pendingOperations", "safetySnapshot", "input", "output", "decision", "result"]) {
    if (diagnostics[field] !== undefined) summary[field] = summarizeShutdownDiagnosticValue(diagnostics[field])
  }
  return summary
}

function addShutdownDiagnostics({ summary, error } = {}) {
  const diagnostics = summarizeShutdownDiagnostics(error?.shutdownDiagnostics)
  if (diagnostics !== undefined) {
    summary.shutdownDiagnostics = diagnostics
  }
}

function summarizeShutdownError({ error, depth = 0 } = {}) {
  const message = getShutdownErrorMessage(error)
  const summary = {
    name: typeof error?.name === "string" ? error.name : "Error",
    code: typeof error?.code === "string" ? error.code : null,
    failureStage: typeof error?.recoveryFailure?.stage === "string"
      ? error.recoveryFailure.stage
      : null,
    ...(message === undefined ? {} : { message: message.slice(0, SHUTDOWN_ERROR_MESSAGE_LIMIT) }),
    ...(typeof error?.stack === "string"
      ? { stack: error.stack.slice(0, SHUTDOWN_ERROR_STACK_LIMIT) }
      : {}),
  }
  for (const field of ["reason", "reasonCode", "failureCode", "failureReason", "stage", "phase", "strategyId", "participantId", "symbol", "market", "decision", "expectedState", "actualState"]) {
    if (error?.[field] !== undefined) summary[field] = summarizeShutdownDiagnosticValue(error[field])
  }
  if (Array.isArray(error?.strategyBlockers)) summary.strategyBlockers = summarizeShutdownDiagnosticValue(error.strategyBlockers)
  if (Array.isArray(error?.blockers)) summary.blockers = summarizeShutdownDiagnosticValue(error.blockers)
  if (Array.isArray(error?.pendingOperations)) summary.pendingOperations = summarizeShutdownDiagnosticValue(error.pendingOperations)
  addShutdownDiagnostics({
    summary,
    error,
  })
  const cause = summarizeShutdownErrorCause({ error,
    depth })
  if (cause !== undefined) {
    summary.cause = cause
  }
  return summary
}

export { summarizeShutdownDiagnosticValue, summarizeShutdownError, summarizeUnresolvedOrder }
