
export function getRecoveryErrorReason(error) {
  if (typeof error?.reason === "string") {
    return error.reason
  }
  const message = typeof error?.message === "string" ? error.message : ""
  const separatorIndex = message.lastIndexOf(": ")
  return separatorIndex >= 0 ? message.slice(separatorIndex + 2) : undefined
}


export function awaitWithShutdownSignal({ operation,
  signal } = {}) {
  throwIfShutdownAborted(signal)
  const operationPromise = Promise.resolve().then(operation)
  if (!signal) {
    return operationPromise
  }

  let abortHandler
  const abortPromise = new Promise((...callbacks) => {
    const [, reject] = callbacks
    abortHandler = () => reject(
      signal.reason ?? new Error("Strategy shutdown participant operation was aborted"),
    )
    signal.addEventListener("abort",
      abortHandler, { once: true })
    if (signal.aborted) {
      abortHandler()
    }
  })
  return Promise.race([operationPromise, abortPromise])
    .finally(() => signal.removeEventListener("abort", abortHandler))
}


export function getAbortStageStatus(signal) {
  return signal?.reason?.code === "STRATEGY_SHUTDOWN_PARTICIPANT_TIMED_OUT"
    ? "TIMED_OUT"
    : "ABORTED"
}


export function throwIfShutdownAborted(signal) {
  if (!signal?.aborted) {
    return
  }
  if (signal.reason instanceof Error) {
    throw signal.reason
  }
  throw Object.assign(
    new Error("Conservative shutdown safety wait was aborted", {
      cause: signal.reason,
    }),
    {
      code: "SHUTDOWN_SAFETY_ABORTED",
    },
  )
}


export function getStageBlockerDetails(error) {
  const details = []
  const recoveryCodes = [
    "SHUTDOWN_RECOVERY_INPUT_UNAVAILABLE",
    "SHUTDOWN_RECOVERY_COVERAGE_INCOMPLETE",
  ]
  const detail = recoveryCodes.includes(error?.code)
    ? getRecoveryErrorReason(error)
    : error?.reason
  const timeoutMs = error?.timeoutMs ?? error?.cause?.timeoutMs
  if (detail) {
    details.push(detail)
  }
  if (Number.isSafeInteger(timeoutMs)) {
    details.push(`timeoutMs=${timeoutMs}`)
  }
  if (typeof error?.retryable === "boolean") {
    details.push(`retryable=${error.retryable}`)
  }
  return details
}


export function createStageBlocker({ stage,
  error } = {}) {
  const reason = error?.code ?? error?.message ?? "FAILED"
  const details = getStageBlockerDetails(error)
  return `${stage}:${reason}${details.length > 0 ? `:${details.join(":")}` : ""}`
}


function getStageOperationTiming({ stageDiagnostics,
  symbol,
  stage,
  status } = {}) {
  const operationKey = `${symbol}:${stage}`
  if (status === "STARTED") {
    const startedAt = Date.now()
    stageDiagnostics.startedAt?.set(operationKey, startedAt)
    return { durationMs: undefined }
  }
  const startedAt = stageDiagnostics.startedAt?.get(operationKey)
  stageDiagnostics.startedAt?.delete(operationKey)
  return {
    durationMs: startedAt === undefined ? undefined : Math.max(0, Date.now() - startedAt),
  }
}


function summarizeStageErrorText(value) {
  return String(value ?? "")
    .replace(
      /(api.?key|secret|access.?token|password|signature|authorization|cookie|credential|bearer)\\s*[:=]\\s*([^\\s,;]+)/gi,
      "$1=[REDACTED]",
    )
    .slice(0, 240)
}


function createStageErrorDetails(error) {
  if (!error) {
    return null
  }
  return Object.freeze({
    name: error.name ?? "Error",
    code: error.code ?? null,
    message: summarizeStageErrorText(error.message ?? error),
    reason: typeof error.reason === "string"
      ? summarizeStageErrorText(error.reason)
      : null,
    retryable: typeof error.retryable === "boolean" ? error.retryable : null,
    timeoutMs: Number.isFinite(error.timeoutMs) ? error.timeoutMs : null,
    causeCode: typeof error.cause?.code === "string" ? error.cause.code : null,
  })
}


function updateStageState({ previous,
  stage,
  status,
  errorDetails } = {}) {
  const failed = ["FAILED", "BLOCKED", "ABORTED", "TIMED_OUT"].includes(status)
  return Object.freeze({
    lastSuccessfulStep: status === "COMPLETED"
      ? stage
      : previous.lastSuccessfulStep ?? null,
    currentOperation: status === "COMPLETED" ? null : stage,
    operationStatus: status,
    lastError: failed ? errorDetails : null,
  })
}


function createStageFailureDiagnosticFields(error) {
  if (!error) {
    return {}
  }
  return {
    failureCode: error.code ?? null,
    failureName: error.name ?? "Error",
    failureMessage: summarizeStageErrorText(error.message ?? error),
    pendingOperation: error.pendingOperation === true,
    ...(typeof error.reason === "string"
      ? { failureReason: summarizeStageErrorText(error.reason) }
      : {}),
    ...(typeof error.cause?.name === "string" ? { causeName: error.cause.name } : {}),
    ...(typeof error.cause?.message === "string"
      ? { causeMessage: summarizeStageErrorText(error.cause.message) }
      : {}),
    ...(typeof error.retryable === "boolean" ? { retryable: error.retryable } : {}),
    ...(Number.isFinite(error.timeoutMs) ? { timeoutMs: error.timeoutMs } : {}),
    ...(typeof error.cause?.code === "string" ? { causeCode: error.cause.code } : {}),
  }
}


function createConservativeStageDiagnosticRecord({
  stageDiagnostics,
  symbol,
  stage,
  status,
  timing,
  error,
} = {}) {
  try {
    return {
      message: `Conservative shutdown ${stage} ${status} for ${symbol}`,
      diagnosticArea: "CONSERVATIVE_SHUTDOWN",
      diagnosticEvent: "CONSERVATIVE_SHUTDOWN_STAGE_TRANSITION",
      shutdownCorrelationId: stageDiagnostics.shutdownCorrelationId ?? null,
      stageOperationKey: `${symbol}:${stage}`,
      symbol,
      shutdownStage: stage,
      stageStatus: status,
      ...(timing.durationMs === undefined ? {} : { durationMs: timing.durationMs }),
      ...createStageFailureDiagnosticFields(error),
    }
  } catch {
    // A diagnostic projection failure must not affect shutdown safety.
    return null
  }
}


function isStageProgressStatus(status) {
  return status === "STARTED" || status === "COMPLETED"
}


function isStageFailureStatus(status) {
  return ["FAILED", "BLOCKED", "ABORTED", "TIMED_OUT"].includes(status)
}


function emitStageDebugRecord({ logger, record } = {}) {
  try {
    logger?.debug?.(record)
  } catch {
    // DEBUG diagnostics are best-effort.
  }
}


function emitStageProgressRecord({ logger, record } = {}) {
  try {
    logger?.info?.(record)
  } catch {
    // Operator-visible progress logging is best-effort.
  }
}


function emitStageFailureRecord({ logger, record } = {}) {
  try {
    const failureLogger = typeof logger?.warn === "function"
      ? logger.warn
      : logger?.error
    failureLogger?.call(logger, record)
  } catch {
    // Operator-visible failure logging is best-effort.
  }
}


function emitConservativeStageDiagnostic(options = {}) {
  const record = createConservativeStageDiagnosticRecord(options)
  if (!record) {
    return
  }
  const { stageDiagnostics, status } = options
  const { logger } = stageDiagnostics
  emitStageDebugRecord({
    logger,
    record,
  })
  if (isStageProgressStatus(status)) {
    emitStageProgressRecord({
      logger,
      record,
    })
    return
  }
  if (isStageFailureStatus(status)) {
    emitStageFailureRecord({
      logger,
      record,
    })
  }
}


export function updateStageDiagnostics({ stageDiagnostics, symbol = "*",
  stage,
  status,
  error } = {}) {
  if (!(stageDiagnostics instanceof Map)) {
    return
  }
  const previous = stageDiagnostics.get(symbol) ?? {}
  const timing = getStageOperationTiming({ stageDiagnostics,
    symbol,
    stage,
    status })
  const errorDetails = createStageErrorDetails(error)
  stageDiagnostics.set(symbol, updateStageState({
    previous,
    stage,
    status,
    errorDetails,
  }))
  emitConservativeStageDiagnostic({
    stageDiagnostics,
    symbol,
    stage,
    status,
    timing,
    error,
  })
}


function resolveStageResult({ stage,
  result,
  symbol,
  stageDiagnostics } = {}) {
  if (result?.ok === true) {
    updateStageDiagnostics({
      stageDiagnostics,
      symbol,
      stage,
      status: "COMPLETED",
    })
    return []
  }
  const errors = Array.isArray(result?.errors) ? result.errors : []
  updateStageDiagnostics({
    stageDiagnostics,
    symbol,
    stage,
    status: "FAILED",
    error: errors[0] ?? new Error(`${stage} returned an unsuccessful result`),
  })
  return errors.length > 0
    ? errors.map((error) => createStageBlocker({
      stage,
      error,
    }))
    : [`${stage}:UNCONFIRMED`]
}


function resolveStageError({ stage,
  error,
  signal,
  symbol,
  stageDiagnostics } = {}) {
  updateStageDiagnostics({
    stageDiagnostics,
    symbol,
    stage,
    status: signal?.aborted ? getAbortStageStatus(signal) : "FAILED",
    error: signal?.reason ?? error,
  })
  if (signal?.aborted) {
    throw signal.reason ?? error
  }
  return [createStageBlocker({
    stage,
    error,
  })]
}


export async function runStage({
  stage,
  operation,
  signal,
  symbol = "*",
  stageDiagnostics,
} = {}) {
  updateStageDiagnostics({
    stageDiagnostics,
    symbol,
    stage,
    status: "STARTED",
  })
  try {
    throwIfShutdownAborted(signal)
    const result = await awaitWithShutdownSignal({
      operation,
      signal,
    })
    throwIfShutdownAborted(signal)
    return resolveStageResult({
      stage,
      result,
      symbol,
      stageDiagnostics,
    })
  } catch (error) {
    return resolveStageError({
      stage,
      error,
      signal,
      symbol,
      stageDiagnostics,
    })
  }
}
