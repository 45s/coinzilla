const SHUTDOWN_ERROR_MESSAGE_LIMIT = 2048
const SHUTDOWN_ERROR_STACK_LIMIT = 8192
const SHUTDOWN_ERROR_CAUSE_DEPTH_LIMIT = 3
const SHUTDOWN_DIAGNOSTIC_DEPTH_LIMIT = 8
const SHUTDOWN_DIAGNOSTIC_ARRAY_LIMIT = 50
const SHUTDOWN_DIAGNOSTIC_STRING_LIMIT = 4096
const SENSITIVE_DIAGNOSTIC_KEY = /(api.?key|secret|password|authorization|access.?token|refresh.?token|signature|credential|private.?key)/i

function summarizeShutdownDiagnosticValue({ value,
  depth = 0 }) {
  if (value === null || typeof value === "boolean" || typeof value === "number") {
    return value
  }
  if (typeof value === "string") {
    return value.slice(0, SHUTDOWN_DIAGNOSTIC_STRING_LIMIT)
  }
  if (typeof value === "bigint") {
    return value.toString()
  }
  if (depth >= SHUTDOWN_DIAGNOSTIC_DEPTH_LIMIT) {
    return "[MAX_DEPTH]"
  }
  if (value instanceof Error) {
    return summarizeDiagnosticError({ error: value,
      depth })
  }
  if (typeof value !== "object") {
    return String(value)
  }
  if (Array.isArray(value)) {
    return summarizeDiagnosticArray({ value,
      depth })
  }
  return summarizeDiagnosticObject({ value,
    depth })
}

function summarizeDiagnosticError({ error,
  depth }) {
  const summary = {
    name: typeof error.name === "string" ? error.name : "Error",
    code: typeof error.code === "string" ? error.code : null,
    ...(typeof error.message === "string"
      ? { message: error.message.slice(0, SHUTDOWN_ERROR_MESSAGE_LIMIT) }
      : {}),
    ...(typeof error.stack === "string"
      ? { stack: error.stack.slice(0, SHUTDOWN_ERROR_STACK_LIMIT) }
      : {}),
  }
  if (error.cause !== undefined) {
    summary.cause = summarizeShutdownDiagnosticValue({
      value: error.cause,
      depth: depth + 1,
    })
  }
  return summary
}

function summarizeDiagnosticArray({ value,
  depth }) {
  const items = value.slice(0, SHUTDOWN_DIAGNOSTIC_ARRAY_LIMIT).map((item) =>
    summarizeShutdownDiagnosticValue({ value: item,
      depth: depth + 1 }))
  if (value.length > SHUTDOWN_DIAGNOSTIC_ARRAY_LIMIT) {
    items.push(`[TRUNCATED ${value.length - SHUTDOWN_DIAGNOSTIC_ARRAY_LIMIT} ITEMS]`)
  }
  return items
}

function summarizeDiagnosticObject({ value,
  depth }) {
  const summary = {}
  for (const [key, entry] of Object.entries(value).slice(0, SHUTDOWN_DIAGNOSTIC_ARRAY_LIMIT)) {
    if (SENSITIVE_DIAGNOSTIC_KEY.test(key)) {
      summary[key] = "[REDACTED]"
    } else if (typeof entry !== "function" && entry !== undefined) {
      summary[key] = summarizeShutdownDiagnosticValue({ value: entry,
        depth: depth + 1 })
    }
  }
  return summary
}
function addStringOrderField({ summary,
  order,
  field,
  value = order?.[field] }) {
  if (typeof value === "string") {
    summary[field] = value
  }
}
function addQuantityOrderField({ summary,
  order,
  field }) {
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
function summarizeShutdownErrorCause({ error,
  depth }) {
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
    summary.marketSafetyDiagnostics = summarizeShutdownDiagnosticValue({ value: market.marketSafetyDiagnostics })
  }
  for (const field of ["shutdownSafetyRevision", "marketRevision"]) {
    if (Number.isSafeInteger(market?.[field]) && market[field] >= 0) {
      summary[field] = market[field]
    }
  }
  if (market?.failure && typeof market.failure === "object" &&
      !Array.isArray(market.failure)) {
    summary.failure = summarizeShutdownDiagnosticValue({ value: market.failure })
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
    if (diagnostics[field] !== undefined) {
      summary[field] = summarizeShutdownDiagnosticValue({ value: diagnostics[field] })
    }
  }
  if (Array.isArray(diagnostics.blockers)) {
    summary.blockers = summarizeShutdownDiagnosticValue({ value: diagnostics.blockers })
  }
  if (Array.isArray(diagnostics.markets)) {
    summary.markets = diagnostics.markets.slice(0, 20).map(summarizeShutdownMarket)
    if (diagnostics.markets.length > 20) {
      summary.truncatedMarketCount = diagnostics.markets.length - 20
    }
  }
  for (const field of ["strategyBlockers", "pendingOperations", "safetySnapshot", "input", "output", "decision", "result"]) {
    if (diagnostics[field] !== undefined) {
      summary[field] = summarizeShutdownDiagnosticValue({ value: diagnostics[field] })
    }
  }
  return summary
}

function addDiagnosticFields({ summary,
  source,
  fields }) {
  for (const field of fields) {
    if (source[field] !== undefined) {
      summary[field] = summarizeShutdownDiagnosticValue({ value: source[field] })
    }
  }
}

function addErrorDiagnosticFields({ summary,
  error }) {
  addDiagnosticFields({
    summary,
    source: error,
    fields: ["reason", "reasonCode", "failureCode", "failureReason", "stage", "phase", "strategyId", "participantId", "symbol", "market", "decision", "expectedState", "actualState"],
  })
  addDiagnosticFields({
    summary,
    source: error,
    fields: ["strategyBlockers", "blockers", "pendingOperations"],
  })
  if (typeof error?.strategyId === "string") {
    summary.strategyId = error.strategyId
  } else if (typeof error?.strategyBlockers?.[0]?.strategyId === "string") {
    summary.strategyId = error.strategyBlockers[0].strategyId
  }
}

function addShutdownDiagnostics({ summary,
  error } = {}) {
  const diagnostics = summarizeShutdownDiagnostics(error?.shutdownDiagnostics)
  if (diagnostics !== undefined) {
    summary.shutdownDiagnostics = diagnostics
  }
}

function summarizeShutdownError({ error,
  depth = 0 } = {}) {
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
  addErrorDiagnosticFields({ summary,
    error })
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
