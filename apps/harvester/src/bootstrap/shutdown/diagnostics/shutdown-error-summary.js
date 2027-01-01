const SHUTDOWN_ERROR_MESSAGE_LIMIT = 2048
const SHUTDOWN_ERROR_STACK_LIMIT = 8192
const SHUTDOWN_ERROR_CAUSE_DEPTH_LIMIT = 3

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
    summary.marketSafetyDiagnostics = market.marketSafetyDiagnostics
  }
  for (const field of ["shutdownSafetyRevision", "marketRevision"]) {
    if (Number.isSafeInteger(market?.[field]) && market[field] >= 0) {
      summary[field] = market[field]
    }
  }
  if (market?.failure && typeof market.failure === "object" &&
      !Array.isArray(market.failure)) {
    summary.failure = market.failure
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
  if (Array.isArray(diagnostics.markets)) {
    summary.markets = diagnostics.markets.slice(0, 20).map(summarizeShutdownMarket)
    if (diagnostics.markets.length > 20) {
      summary.truncatedMarketCount = diagnostics.markets.length - 20
    }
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

export { summarizeShutdownError, summarizeUnresolvedOrder }
