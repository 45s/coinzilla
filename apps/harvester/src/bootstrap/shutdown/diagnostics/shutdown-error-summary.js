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
function summarizeShutdownDiagnostics(diagnostics) {
  if (!diagnostics || typeof diagnostics !== "object" || Array.isArray(diagnostics)) {
    return undefined
  }
  const summary = {}
  if (typeof diagnostics.strategyId === "string") {
    summary.strategyId = diagnostics.strategyId
  }
  if (Array.isArray(diagnostics.markets)) {
    summary.markets = diagnostics.markets.slice(0, 20).map((market) => {
      const item = {}
      if (typeof market?.symbol === "string") {
        item.symbol = market.symbol
      }
      if (Array.isArray(market?.blockers)) {
        item.blockers = market.blockers
          .filter((blocker) => typeof blocker === "string")
          .slice(0, 20)
      }
      if (market?.marketSafetyDiagnostics &&
          typeof market.marketSafetyDiagnostics === "object" &&
          !Array.isArray(market.marketSafetyDiagnostics)) {
        item.marketSafetyDiagnostics = market.marketSafetyDiagnostics
      }
      for (const field of ["shutdownSafetyRevision", "marketRevision"]) {
        if (Number.isSafeInteger(market?.[field]) && market[field] >= 0) {
          item[field] = market[field]
        }
      }
      if (market?.failure && typeof market.failure === "object" &&
          !Array.isArray(market.failure)) {
        item.failure = market.failure
      }
      return item
    })
    if (diagnostics.markets.length > 20) {
      summary.truncatedMarketCount = diagnostics.markets.length - 20
    }
  }
  return summary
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
  const shutdownDiagnostics = summarizeShutdownDiagnostics(error?.shutdownDiagnostics)
  if (shutdownDiagnostics !== undefined) {
    summary.shutdownDiagnostics = shutdownDiagnostics
  }
  const cause = summarizeShutdownErrorCause({ error,
    depth })
  if (cause !== undefined) {
    summary.cause = cause
  }
  return summary
}

export { summarizeShutdownError, summarizeUnresolvedOrder }
