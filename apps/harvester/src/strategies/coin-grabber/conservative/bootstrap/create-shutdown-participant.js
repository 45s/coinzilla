import { StrategyId } from "../../../../shared/domain/strategy-ids.js"

const CONSERVATIVE_SHUTDOWN_PRICE_REFRESH_TIMEOUT_MS = 600_000
const MAX_CONSERVATIVE_SHUTDOWN_SAFETY_PASSES_WITHOUT_SIGNAL = 2

function getRecoveryErrorReason(error) {
  if (typeof error?.reason === "string") {
    return error.reason
  }
  const message = typeof error?.message === "string" ? error.message : ""
  const separatorIndex = message.lastIndexOf(": ")
  return separatorIndex >= 0 ? message.slice(separatorIndex + 2) : undefined
}

function isRefreshableRecoveryPriceFailure(result) {
  return result?.ok === false && result.errors?.some((error) =>
    error?.code === "SHUTDOWN_RECOVERY_INPUT_UNAVAILABLE" &&
    ["MARKET_PRICE_UNAVAILABLE", "STALE_MARKET_PRICE"].includes(getRecoveryErrorReason(error))
  )
}

function createRecoveryPriceRefreshFailure({ symbol,
  error } = {}) {
  const reason = error?.code === "MARKET_PRICE_REFRESH_TIMEOUT"
    ? "MARKET_PRICE_REFRESH_TIMEOUT"
    : "MARKET_PRICE_REFRESH_ABORTED"
  return {
    ok: false,
    errors: [Object.assign(
      new Error(`Shutdown recovery for ${symbol} could not obtain a fresh market-price event: ${reason}`),
      {
        code: "SHUTDOWN_RECOVERY_INPUT_UNAVAILABLE",
        reason,
        timeoutMs: error?.timeoutMs ?? CONSERVATIVE_SHUTDOWN_PRICE_REFRESH_TIMEOUT_MS,
        retryable: error?.code === "MARKET_PRICE_REFRESH_TIMEOUT",
        cause: error,
      },
    )],
  }
}

function awaitWithShutdownSignal({ operation,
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

function getAbortStageStatus(signal) {
  return signal?.reason?.code === "STRATEGY_SHUTDOWN_PARTICIPANT_TIMED_OUT"
    ? "TIMED_OUT"
    : "ABORTED"
}

function throwIfShutdownAborted(signal) {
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

function getStageBlockerDetails(error) {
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

function createStageBlocker({ stage,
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

function createStageErrorDetails(error) {
  if (!error) {
    return null
  }
  return Object.freeze({
    name: error.name ?? "Error",
    code: error.code ?? null,
    message: error.message ?? String(error),
    reason: typeof error.reason === "string" ? error.reason : null,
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

function emitConservativeStageDiagnostic({ stageDiagnostics,
  symbol,
  stage,
  status,
  timing,
  error } = {}) {
  try {
    stageDiagnostics.logger?.debug?.({
      message: "Conservative shutdown stage diagnostic",
      diagnosticArea: "CONSERVATIVE_SHUTDOWN",
      diagnosticEvent: "CONSERVATIVE_SHUTDOWN_STAGE_TRANSITION",
      shutdownCorrelationId: stageDiagnostics.shutdownCorrelationId ?? null,
      symbol,
      shutdownStage: stage,
      stageStatus: status,
      ...(timing.durationMs === undefined ? {} : { durationMs: timing.durationMs }),
      ...(error ? {
        failureCode: error.code ?? null,
        failureName: error.name ?? "Error",
        pendingOperation: error.pendingOperation === true,
        ...(typeof error.reason === "string" ? { failureReason: error.reason } : {}),
        ...(typeof error.retryable === "boolean" ? { retryable: error.retryable } : {}),
        ...(Number.isFinite(error.timeoutMs) ? { timeoutMs: error.timeoutMs } : {}),
        ...(typeof error.cause?.code === "string" ? { causeCode: error.cause.code } : {}),
      } : {}),
    })
  } catch {
    // A diagnostic failure must not affect Conservative shutdown safety.
  }
}

function updateStageDiagnostics({ stageDiagnostics, symbol = "*",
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

async function runStage({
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

function getUserDataDrainErrors(result) {
  if (Array.isArray(result?.errors)) {
    return result.errors
  }
  return result?.error ? [result.error] : []
}

function resolveUserDataDrainResult({ result,
  stage,
  symbol,
  stageDiagnostics } = {}) {
  if (result?.ok !== false) {
    updateStageDiagnostics({
      stageDiagnostics,
      symbol,
      stage,
      status: "COMPLETED",
    })
    return []
  }
  const errors = getUserDataDrainErrors(result)
  updateStageDiagnostics({
    stageDiagnostics,
    symbol,
    stage,
    status: "FAILED",
    error: errors[0] ?? new Error("USER_DATA_DRAIN returned an unsuccessful result"),
  })
  return errors.length > 0
    ? errors.map((error) => createStageBlocker({
      stage,
      error,
    }))
    : ["USER_DATA_DRAIN:UNCONFIRMED"]
}

function resolveUserDataDrainError({ error,
  signal,
  symbol,
  stageDiagnostics } = {}) {
  const stage = "USER_DATA_DRAIN"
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

async function drainUserData({
  drainUserDataEvents,
  signal,
  symbol = "*",
  stageDiagnostics,
} = {}) {
  const stage = "USER_DATA_DRAIN"
  updateStageDiagnostics({
    stageDiagnostics,
    symbol,
    stage,
    status: "STARTED",
  })
  try {
    throwIfShutdownAborted(signal)
    const result = await awaitWithShutdownSignal({
      operation: drainUserDataEvents,
      signal,
    })
    throwIfShutdownAborted(signal)
    return resolveUserDataDrainResult({
      result,
      stage,
      symbol,
      stageDiagnostics,
    })
  } catch (error) {
    return resolveUserDataDrainError({
      error,
      signal,
      symbol,
      stageDiagnostics,
    })
  }
}

function createJournalFlushUnavailableResult({ symbol,
  stageDiagnostics,
  stage } = {}) {
  const error = new Error("JOURNAL_FLUSH_UNAVAILABLE")
  updateStageDiagnostics({
    stageDiagnostics,
    symbol,
    stage,
    status: "FAILED",
    error,
  })
  return {
    durable: false,
    blockers: ["JOURNAL_FLUSH_UNAVAILABLE"],
  }
}

function createJournalFlushResult({ result,
  symbol,
  stageDiagnostics,
  stage } = {}) {
  if (result?.ok === true && result?.durable === true) {
    updateStageDiagnostics({
      stageDiagnostics,
      symbol,
      stage,
      status: "COMPLETED",
    })
    return {
      durable: true,
      blockers: [],
    }
  }
  const errors = Array.isArray(result?.errors) ? result.errors : []
  updateStageDiagnostics({
    stageDiagnostics,
    symbol,
    stage,
    status: "FAILED",
    error: errors[0] ?? new Error("Journal flush did not confirm durability"),
  })
  return {
    durable: false,
    blockers: errors.length > 0
      ? errors.map((error) => createStageBlocker({
        stage: "JOURNAL_FLUSH",
        error,
      }))
      : ["JOURNAL_NOT_DURABLE"],
  }
}

async function flushJournal({
  eventPublisher,
  signal,
  symbol = "*",
  stageDiagnostics,
} = {}) {
  const stage = "JOURNAL_FLUSH"
  updateStageDiagnostics({
    stageDiagnostics,
    symbol,
    stage,
    status: "STARTED",
  })
  try {
    throwIfShutdownAborted(signal)
    if (typeof eventPublisher?.flush !== "function") {
      return createJournalFlushUnavailableResult({
        symbol,
        stageDiagnostics,
        stage,
      })
    }
    const result = await awaitWithShutdownSignal({
      operation: () => eventPublisher.flush(),
      signal,
    })
    throwIfShutdownAborted(signal)
    return createJournalFlushResult({
      result,
      symbol,
      stageDiagnostics,
      stage,
    })
  } catch (error) {
    updateStageDiagnostics({
      stageDiagnostics,
      symbol,
      stage,
      status: signal?.aborted ? "ABORTED" : "FAILED",
      error: signal?.reason ?? error,
    })
    if (signal?.aborted) {
      throw signal.reason ?? error
    }
    return {
      durable: false,
      blockers: [createStageBlocker({
        stage: "JOURNAL_FLUSH",
        error,
      })],
    }
  }
}

function getExternalBlockers({ getShutdownBlockers,
  symbol } = {}) {
  try {
    const blockers = getShutdownBlockers({ symbol })
    return (Array.isArray(blockers) ? blockers : [blockers])
      .filter((blocker) => blocker !== undefined && blocker !== null && blocker !== "")
  } catch (error) {
    return [createStageBlocker({
      stage: "SHUTDOWN_BLOCKER_INSPECTION",
      error,
    })]
  }
}

function getMarketBlockers({ snapshot,
  symbol } = {}) {
  const market = snapshot.markets.find((entry) => entry.symbol === symbol)
  return market?.blockers ?? ["MARKET_SAFETY_MARKER_MISSING"]
}

function createMarketSafetyError({ symbol,
  blockers } = {}) {
  const error = new Error(
    `Conservative shutdown safety is not proven for ${symbol}: ${blockers.join(", ")}`,
  )
  error.code = "CONSERVATIVE_SHUTDOWN_SAFETY_UNPROVEN"
  error.symbol = symbol
  error.blockers = blockers
  return error
}

async function collectStageBlockers({ blockers,
  reconciliationBlockers,
  stage,
  operation,
  signal,
  symbol,
  stageDiagnostics } = {}) {
  const stageBlockers = await runStage({ stage,
    operation,
    signal,
    symbol,
    stageDiagnostics })
  blockers.push(...stageBlockers)
  reconciliationBlockers?.push(...stageBlockers)
}

async function collectDrainBlockers({ blockers,
  reconciliationBlockers,
  drainUserDataEvents,
  signal,
  symbol,
  stageDiagnostics } = {}) {
  const drainBlockers = await drainUserData({
    drainUserDataEvents,
    signal,
    symbol,
    stageDiagnostics,
  })
  blockers.push(...drainBlockers)
  reconciliationBlockers?.push(...drainBlockers)
}

async function reconcileOwnedOrders({
  engine,
  symbol,
  blockers,
  reconciliationBlockers,
  drainUserDataEvents,
  signal,
  stageDiagnostics,
} = {}) {
  const stages = [
    {
      stage: "OWNED_ORDER_RECONCILIATION",
      operation: () => engine.reconcileOwnedOrders({
        symbol,
        strategyId: StrategyId.COIN_GRABBER,
        recoveryMode: true,
      }),
    },
    {
      stage: "OWNED_BUY_CANCELLATION",
      operation: () => engine.cancelOwnedBuyOrdersForShutdown({
        symbol,
        strategyId: StrategyId.COIN_GRABBER,
        recoveryMode: true,
      }),
    },
    {
      stage: "FINAL_OWNED_ORDER_RECONCILIATION",
      operation: () => engine.reconcileOwnedOrders({
        symbol,
        strategyId: StrategyId.COIN_GRABBER,
        recoveryMode: true,
      }),
    },
  ]
  for (const { stage,
    operation } of stages) {
    await collectStageBlockers({
      blockers,
      reconciliationBlockers,
      stage,
      operation,
      signal,
      symbol,
      stageDiagnostics,
    })
    await collectDrainBlockers({
      blockers,
      reconciliationBlockers,
      drainUserDataEvents,
      signal,
      symbol,
      stageDiagnostics,
    })
  }
}

async function reconcileRecoverySellsWithFreshPrice({ engine,
  symbol,
  signal,
  getPriceRefreshTimeoutMs = () => CONSERVATIVE_SHUTDOWN_PRICE_REFRESH_TIMEOUT_MS } = {}) {
  const result = await engine.reconcileRecoverySellsForShutdown({
    symbols: [symbol],
  })
  throwIfShutdownAborted(signal)
  if (
    !isRefreshableRecoveryPriceFailure(result) ||
    typeof engine.waitForFreshMarketPrice !== "function"
  ) {
    if (result?.ok !== true) {
      return result
    }
    return result
  }
  try {
    await engine.waitForFreshMarketPrice({
      symbol,
      timeoutMs: getPriceRefreshTimeoutMs(),
      signal,
    })
  } catch (error) {
    if (signal?.aborted) {
      throw signal.reason ?? error
    }
    return createRecoveryPriceRefreshFailure({
      symbol,
      error,
    })
  }
  throwIfShutdownAborted(signal)
  const refreshedResult = await engine.reconcileRecoverySellsForShutdown({
    symbols: [symbol],
  })
  if (refreshedResult?.ok !== true) {
    return refreshedResult
  }
  return refreshedResult
}

async function reconcileRecoverySells({
  engine,
  symbol,
  blockers,
  reconciliationBlockers,
  drainUserDataEvents,
  signal,
  stageDiagnostics,
  getPriceRefreshTimeoutMs,
} = {}) {
  if (blockers.length > 0) {
    return
  }
  const recoveryBlockers = await runStage({
    stage: "RECOVERY_SELL_RECONCILIATION",
    signal,
    symbol,
    stageDiagnostics,
    operation: () => reconcileRecoverySellsWithFreshPrice({
      engine,
      symbol,
      signal,
      getPriceRefreshTimeoutMs,
    }),
  })
  blockers.push(...recoveryBlockers)
  await collectDrainBlockers({
    blockers,
    reconciliationBlockers,
    drainUserDataEvents,
    signal,
    symbol,
    stageDiagnostics,
  })
  if (blockers.length > 0) {
    return
  }
  await collectStageBlockers({
    blockers,
    reconciliationBlockers,
    stage: "POST_RECOVERY_OWNED_ORDER_RECONCILIATION",
    operation: () => engine.reconcileOwnedOrders({
        symbol,
        strategyId: StrategyId.COIN_GRABBER,
        recoveryMode: true,
      }),
    signal,
    symbol,
    stageDiagnostics,
  })
  await collectDrainBlockers({
    blockers,
    reconciliationBlockers,
    drainUserDataEvents,
    signal,
    symbol,
    stageDiagnostics,
  })
}


function appendRecoverySellCoverageBlockers({ result,
  blockers,
  failureStage,
} = {}) {
  const findings = result?.data?.findings ?? []
  if (findings.length === 0) {
    blockers.push(`${failureStage}_UNVERIFIED`)
    return
  }
  const errorDetails = getStageBlockerDetails(result?.errors?.[0])
    .filter((detail) => detail !== result?.errors?.[0]?.reason)
  const detailSuffix = errorDetails.length > 0 ? `:${errorDetails.join(":")}` : ""
  for (const finding of findings) {
    blockers.push(`${failureStage}:${finding.reason}${detailSuffix}`)
  }
}
function recordRecoverySellCoverageResult({
  result,
  blockers,
  symbol,
  stageDiagnostics,
  stage,
} = {}) {
  const covered = result?.ok === true && result.data?.covered === true
  updateStageDiagnostics({
    stageDiagnostics,
    symbol,
    stage,
    status: covered ? "COMPLETED" : "FAILED",
    ...(covered ? {} : {
      error: result?.errors?.[0] ?? new Error("Owned SELL terminality was not confirmed"),
    }),
  })
  if (!covered) {
    appendRecoverySellCoverageBlockers({
      result,
      blockers,
      failureStage: result?.data?.failureStage ?? "RECOVERY_SELL_COVERAGE",
    })
  }
  return result
}

function createBlockedRecoverySellCoverageResult({ symbol,
  stageDiagnostics,
  stage } = {}) {
  updateStageDiagnostics({
    stageDiagnostics,
    symbol,
    stage,
    status: "BLOCKED",
    error: new Error("Prior reconciliation blockers prevent recovery SELL coverage verification"),
  })
  return {
    ok: false,
    data: {
      covered: false,
      findings: [],
    },
  }
}

function handleRecoverySellCoverageError({
  error,
  blockers,
  signal,
  symbol,
  stageDiagnostics,
  stage,
} = {}) {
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
  blockers.push(createStageBlocker({
    stage,
    error,
  }))
  return {
    ok: false,
    data: {
      covered: false,
      findings: [],
    },
  }
}


function createUnavailableSellAuditResult({ code,
  message } = {}) {
  return {
    ok: false,
    errors: [Object.assign(new Error(message), { code })],
    data: {
      covered: false,
      findings: [],
    },
  }
}

function isSellAuditCovered(result) {
  return result?.ok === true && result.data?.covered === true
}

function getShutdownBuyEvidenceSignature({ engine,
  symbol } = {}) {
  if (typeof engine.getOrders !== "function" ||
      typeof engine.getOrderOwnership !== "function") {
    return null
  }
  const evidence = engine.getOrders()
    .filter((order) => {
      if (order.side !== "BUY" || order.market?.symbol !== symbol) {
        return false
      }
      const ownership = engine.getOrderOwnership({
        clientOrderId: order.clientOrderId,
        brokerOrderId: order.brokerOrderId,
      })
      return ownership?.strategyId === StrategyId.COIN_GRABBER
    })
    .map((order) => [
      order.clientOrderId ?? null,
      order.brokerOrderId ?? null,
      order.executedQuantity?.amount ?? order.executedQuantity ?? null,
    ])
    .sort((...orders) => {
      const [left, right] = orders
      return String(left[0]).localeCompare(String(right[0]))
    })
  return JSON.stringify(evidence)
}

function createBuyEvidenceChangedFailure({ symbol } = {}) {
  return {
    ok: false,
    data: {
      covered: false,
      failureStage: "RECOVERY_SELL_COVERAGE",
      findings: [{
        symbol,
        reason: "LATE_BUY_FILL_INVALIDATED_RECOVERY_COVERAGE",
      }],
    },
  }
}

async function proveRecoverySellCoverage({ engine, symbol } = {}) {
  if (typeof engine.auditShutdownRecoverySellCoverage !== "function") {
    return createUnavailableSellAuditResult({
      code: "RECOVERY_SELL_COVERAGE_AUDIT_UNAVAILABLE",
      message: "Conservative recovery SELL coverage audit is unavailable",
    })
  }
  const coverage = await engine.auditShutdownRecoverySellCoverage({
    symbols: [symbol],
  })
  if (!isSellAuditCovered(coverage)) {
    return {
      ...coverage,
      data: {
        ...coverage?.data,
        failureStage: "RECOVERY_SELL_COVERAGE",
      },
    }
  }
  return coverage
}
async function drainUserDataAfterRecoverySellCoverage({
  drainUserDataEvents,
  symbol,
  signal,
  stageDiagnostics,
} = {}) {
  if (typeof drainUserDataEvents !== "function") {
    return undefined
  }
  return awaitWithShutdownSignal({
    operation: () => drainUserDataEvents({
      symbol,
      signal,
      stageDiagnostics,
    }),
    signal,
  })
}

function verifyBuyEvidenceUnchanged({
  engine,
  symbol,
  currentSignature,
} = {}) {
  const finalSignature = getShutdownBuyEvidenceSignature({
    engine,
    symbol,
  })
  if (finalSignature !== currentSignature) {
    return {
      ok: false,
      error: createBuyEvidenceChangedFailure({ symbol }),
    }
  }
  return {
    ok: true,
    signature: finalSignature,
  }
}

async function verifyRecoverySellCoverageAfterDrain({
  coverageResult,
  engine,
  symbol,
  currentBuyEvidenceSignature,
  drainUserDataEvents,
  signal,
  stageDiagnostics,
} = {}) {
  const drained = await drainUserDataAfterRecoverySellCoverage({
    drainUserDataEvents,
    symbol,
    signal,
    stageDiagnostics,
  })
  if (drained?.ok === false) {
    return {
      ...drained,
      data: {
        ...drained.data,
        failureStage: "POST_RECOVERY_SELL_COVERAGE_USER_DATA_DRAIN",
      },
    }
  }
  const finalBuyEvidence = verifyBuyEvidenceUnchanged({
    engine,
    symbol,
    currentSignature: currentBuyEvidenceSignature,
  })
  if (!finalBuyEvidence.ok) {
    return finalBuyEvidence.error
  }
  return {
    ...coverageResult,
    data: {
      ...coverageResult?.data,
      failureStage: "RECOVERY_SELL_COVERAGE",
      buyEvidenceSignature: finalBuyEvidence.signature,
    },
  }
}

function getStaleRecoveryCoveragePriceFinding({ coverageResult, symbol } = {}) {
  return coverageResult?.data?.findings?.find((finding) =>
    finding.symbol === symbol &&
    ["MARKET_PRICE_UNAVAILABLE", "STALE_MARKET_PRICE"].includes(finding.reason)
  )
}

function createRecoveryCoveragePriceRefreshFailure({ symbol, error } = {}) {
  const reason = error?.code === "MARKET_PRICE_REFRESH_TIMEOUT"
    ? "MARKET_PRICE_REFRESH_TIMEOUT"
    : "MARKET_PRICE_REFRESH_ABORTED"
  const refreshError = Object.assign(
    new Error(`Recovery SELL coverage for ${symbol} could not obtain a fresh market-price event: ${reason}`),
    {
      code: "SHUTDOWN_RECOVERY_INPUT_UNAVAILABLE",
      reason,
      timeoutMs: error?.timeoutMs ?? CONSERVATIVE_SHUTDOWN_PRICE_REFRESH_TIMEOUT_MS,
      retryable: error?.code === "MARKET_PRICE_REFRESH_TIMEOUT",
      cause: error,
    },
  )
  return {
    ok: false,
    errors: [refreshError],
    data: {
      covered: false,
      failureStage: "RECOVERY_SELL_COVERAGE",
      findings: [{
        symbol,
        reason,
      }],
    },
  }
}

async function refreshStaleRecoveryCoveragePrice({
  engine,
  symbol,
  coverageResult,
  signal,
  getPriceRefreshTimeoutMs,
} = {}) {
  const stalePriceFinding = getStaleRecoveryCoveragePriceFinding({
    coverageResult,
    symbol,
  })
  if (!stalePriceFinding || typeof engine.waitForFreshMarketPrice !== "function") {
    return coverageResult
  }
  try {
    await awaitWithShutdownSignal({
      operation: () => engine.waitForFreshMarketPrice({
        symbol,
        timeoutMs: getPriceRefreshTimeoutMs(),
        signal,
      }),
      signal,
    })
  } catch (error) {
    if (signal?.aborted) {
      throw signal.reason ?? error
    }
    return createRecoveryCoveragePriceRefreshFailure({
      symbol,
      error,
    })
  }
  throwIfShutdownAborted(signal)
  return engine.auditShutdownRecoverySellCoverage({
    symbols: [symbol],
  })
}

async function auditRecoverySellCoverageStability({
  engine,
  symbol,
  drainUserDataEvents,
  signal,
  stageDiagnostics,
  getPriceRefreshTimeoutMs,
} = {}) {
  const currentBuyEvidenceSignature = getShutdownBuyEvidenceSignature({
    engine,
    symbol,
  })
  let coverageResult = await proveRecoverySellCoverage({
    engine,
    symbol,
  })
  if (!isSellAuditCovered(coverageResult)) {
    coverageResult = await refreshStaleRecoveryCoveragePrice({
      engine,
      symbol,
      coverageResult,
      signal,
      getPriceRefreshTimeoutMs,
    })
  }
  if (!isSellAuditCovered(coverageResult)) {
    return coverageResult
  }
  return verifyRecoverySellCoverageAfterDrain({
    coverageResult,
    engine,
    symbol,
    currentBuyEvidenceSignature,
    drainUserDataEvents,
    signal,
    stageDiagnostics,
  })
}
async function auditRecoverySellCoverage({
  engine,
  symbol,
  blockers,
  drainUserDataEvents,
  signal,
  stageDiagnostics,
  getPriceRefreshTimeoutMs,
} = {}) {
  const stage = "RECOVERY_SELL_COVERAGE"
  updateStageDiagnostics({
    stageDiagnostics,
    symbol,
    stage,
    status: "STARTED",
  })
  if (blockers.length > 0) {
    return createBlockedRecoverySellCoverageResult({
      symbol,
      stageDiagnostics,
      stage,
    })
  }
  try {
    throwIfShutdownAborted(signal)
    const result = await awaitWithShutdownSignal({
      operation: () => auditRecoverySellCoverageStability({
        engine,
        symbol,
        drainUserDataEvents,
        signal,
        stageDiagnostics,
        getPriceRefreshTimeoutMs,
      }),
      signal,
    })
    throwIfShutdownAborted(signal)
    return recordRecoverySellCoverageResult({
      result,
      blockers,
      symbol,
      stageDiagnostics,
      stage,
    })
  } catch (error) {
    return handleRecoverySellCoverageError({
      error,
      blockers,
      signal,
      symbol,
      stageDiagnostics,
      stage,
    })
  }
}

function emitMarketSafetyAuditFailureDiagnostic({
  logger,
  symbol,
  error,
  shutdownCorrelationId,
} = {}) {
  try {
    logger?.debug?.({
      message: "Conservative market shutdown safety audit failed",
      diagnosticArea: "CONSERVATIVE_SHUTDOWN",
      diagnosticEvent: "CONSERVATIVE_SHUTDOWN_MARKET_SAFETY_AUDIT_FAILED",
      shutdownCorrelationId: shutdownCorrelationId ?? null,
      shutdownStage: "SHUTDOWN_SAFETY_AUDIT",
      strategyId: StrategyId.COIN_GRABBER,
      symbol,
      failureCode: error.code ?? null,
      failureName: error.name ?? "Error",
      failureReason: typeof error.reason === "string" ? error.reason : null,
      retryable: typeof error.retryable === "boolean" ? error.retryable : null,
      timeoutMs: Number.isFinite(error.timeoutMs) ? error.timeoutMs : null,
      causeCode: typeof error.cause?.code === "string" ? error.cause.code : null,
    })
  } catch {
    // Shutdown diagnostics are best-effort and cannot change the safety decision.
  }
}

function emitMarketSafetyUnprovenDiagnostic({
  logger,
  symbol,
  blockers,
  safety,
  marketSnapshot,
  shutdownCorrelationId,
} = {}) {
  try {
    logger?.debug?.({
      message: "Conservative market shutdown safety evidence",
      diagnosticArea: "CONSERVATIVE_SHUTDOWN",
      diagnosticEvent: "CONSERVATIVE_SHUTDOWN_MARKET_SAFETY_UNPROVEN",
      shutdownCorrelationId: shutdownCorrelationId ?? null,
      shutdownStage: "SHUTDOWN_SAFETY_AUDIT",
      strategyId: StrategyId.COIN_GRABBER,
      symbol,
      blockers,
      shutdownSafetyRevision: safety.data.revision,
      marketRevision: marketSnapshot?.revision ?? null,
      marketSafetyDiagnostics: marketSnapshot?.diagnostics ?? null,
    })
  } catch {
    // Shutdown diagnostics are best-effort and cannot change the safety decision.
  }
}

function createMarketSafetyAuditFailureResult({
  safety,
  symbol,
  logger,
  shutdownCorrelationId,
} = {}) {
  const error = safety?.errors?.[0] ?? new Error("Conservative market safety assessment failed")
  emitMarketSafetyAuditFailureDiagnostic({
    logger,
    symbol,
    error,
    shutdownCorrelationId,
  })
  logger?.error?.({
    message: "Conservative market shutdown safety assessment failed",
    strategyId: StrategyId.COIN_GRABBER,
    symbol,
    error,
  })
  return {
    ok: false,
    blockers: [error.message],
  }
}

function createMarketSafetyUnprovenResult({
  safety,
  symbol,
  logger,
  marketSnapshot,
  marketBlockers,
  shutdownCorrelationId,
} = {}) {
  emitMarketSafetyUnprovenDiagnostic({
    logger,
    symbol,
    blockers: marketBlockers,
    safety,
    marketSnapshot,
    shutdownCorrelationId,
  })
  logger?.error?.({
    message: "Conservative market is not safe to shut down",
    strategyId: StrategyId.COIN_GRABBER,
    symbol,
    blockers: marketBlockers,
    shutdownSafetyRevision: safety.data.revision,
  })
  return {
    ok: false,
    blockers: marketBlockers,
  }
}

function createMarketSafetyResult({
  safety,
  symbol,
  logger,
  shutdownCorrelationId,
} = {}) {
  if (safety?.ok !== true) {
    return createMarketSafetyAuditFailureResult({
      safety,
      symbol,
      logger,
      shutdownCorrelationId,
    })
  }
  const marketSnapshot = safety.data.markets.find((market) => market.symbol === symbol)
  const marketBlockers = getMarketBlockers({
    snapshot: safety.data,
    symbol,
  })
  if (marketBlockers.length > 0) {
    return createMarketSafetyUnprovenResult({
      safety,
      symbol,
      logger,
      marketSnapshot,
      marketBlockers,
      shutdownCorrelationId,
    })
  }
  logger?.info?.({
    message: "Conservative market is safe to shut down",
    strategyId: StrategyId.COIN_GRABBER,
    symbol,
    shutdownSafetyRevision: safety.data.revision,
  })
  return {
    ok: true,
    blockers: [],
  }
}

async function assessMarketSafety({
  engine,
  symbol,
  blockers,
  reconciliationComplete,
  journalDurable,
  coverageResult,
  getShutdownBlockers,
  logger,
  signal,
  stageDiagnostics,
} = {}) {
  const stage = "SHUTDOWN_SAFETY_AUDIT"
  updateStageDiagnostics({
    stageDiagnostics,
    symbol,
    stage,
    status: "STARTED",
  })
  try {
    throwIfShutdownAborted(signal)
  } catch (error) {
    updateStageDiagnostics({
      stageDiagnostics,
      symbol,
      stage,
      status: getAbortStageStatus(signal),
      error,
    })
    throw error
  }
  blockers.push(...getExternalBlockers({
    getShutdownBlockers,
    symbol,
  }))
  const safety = await awaitWithShutdownSignal({
    operation: () => engine.auditShutdownSafety({
      symbol,
      reconciliationComplete,
      journalDurable,
      coverageResult,
      externalBlockers: blockers,
    }),
    signal,
  })
  throwIfShutdownAborted(signal)
  updateStageDiagnostics({
    stageDiagnostics,
    symbol,
    stage,
    status: safety?.ok === true ? "COMPLETED" : "FAILED",
    error: safety?.errors?.[0],
  })
  return createMarketSafetyResult({
    safety,
    symbol,
    logger,
    shutdownCorrelationId: stageDiagnostics.shutdownCorrelationId,
  })
}

async function reconcileAndAuditMarketOrders({
  engine,
  symbol,
  blockers,
  reconciliationBlockers,
  drainUserDataEvents,
  signal,
  stageDiagnostics,
  getPriceRefreshTimeoutMs,
} = {}) {
  await reconcileOwnedOrders({
    engine,
    symbol,
    blockers,
    reconciliationBlockers,
    drainUserDataEvents,
    signal,
    stageDiagnostics,
  })
  await reconcileRecoverySells({
    engine,
    symbol,
    blockers,
    reconciliationBlockers,
    drainUserDataEvents,
    signal,
    stageDiagnostics,
    getPriceRefreshTimeoutMs,
  })
  return auditRecoverySellCoverage({
    engine,
    symbol,
    blockers,
    drainUserDataEvents,
    signal,
    stageDiagnostics,
    getPriceRefreshTimeoutMs,
  })
}

async function secureMarket({
  engine,
  eventPublisher,
  drainUserDataEvents,
  getShutdownBlockers,
  logger,
  symbol,
  initialDrainBlockers,
  signal,
  stageDiagnostics,
  getPriceRefreshTimeoutMs,
} = {}) {
  const blockers = [...initialDrainBlockers]
  const reconciliationBlockers = [...initialDrainBlockers]
  const coverageResult = await reconcileAndAuditMarketOrders({
    engine,
    symbol,
    blockers,
    reconciliationBlockers,
    drainUserDataEvents,
    signal,
    stageDiagnostics,
    getPriceRefreshTimeoutMs,
  })
  const journal = await flushJournal({
    eventPublisher,
    signal,
    symbol,
    stageDiagnostics,
  })
  blockers.push(...journal.blockers)

  return assessMarketSafety({
    engine,
    symbol,
    blockers,
    reconciliationComplete: reconciliationBlockers.length === 0,
    journalDurable: journal.durable,
    coverageResult,
    getShutdownBlockers,
    logger,
    signal,
    stageDiagnostics,
  })
}

function createMarketFailure({ symbol,
  result } = {}) {
  let { blockers } = result
  if (!Array.isArray(blockers) || blockers.length === 0) {
    blockers = [result.error?.message ?? "MARKET_SAFETY_ASSESSMENT_FAILED"]
  }
  return {
    symbol,
    blockers,
  }
}

const RETRYABLE_CONSERVATIVE_SHUTDOWN_FAILURE_PREFIXES = Object.freeze([
  "OWNED_ORDER_RECONCILIATION:",
  "OWNED_BUY_CANCELLATION:",
  "FINAL_OWNED_ORDER_RECONCILIATION:",
  "POST_RECOVERY_OWNED_ORDER_RECONCILIATION:",
  "RECOVERY_SELL_COVERAGE:",
  "LATE_BUY_FILL_INVALIDATED_RECOVERY_COVERAGE",
  "LATE_MARKET_PRICE_INVALIDATED_RECOVERY_COVERAGE",
  "LATE_MARKET_PRICE_EVIDENCE",
])

const RETRYABLE_CONSERVATIVE_SHUTDOWN_DERIVED_BLOCKERS = Object.freeze([
  "ORDER_OR_FILL_RECONCILIATION_INCOMPLETE",
  "RECOVERY_SELL_COVERAGE_UNVERIFIED",
])

function isRetryableConservativeShutdownFailure({ failedMarkets } = {}) {
  if (!Array.isArray(failedMarkets) || failedMarkets.length === 0) {
    return false
  }
  const isRetryableRecoveryPriceRefreshFailure = (blocker) =>
    typeof blocker === "string" &&
    blocker.startsWith("RECOVERY_SELL_RECONCILIATION:SHUTDOWN_RECOVERY_INPUT_UNAVAILABLE:MARKET_PRICE_REFRESH_TIMEOUT:") &&
    blocker.includes(":retryable=true")
  const isNonRetryableRecoveryCoverageRefreshFailure = (blocker) =>
    typeof blocker === "string" &&
    (blocker === "RECOVERY_SELL_COVERAGE:MARKET_PRICE_REFRESH_ABORTED" ||
      blocker.startsWith("RECOVERY_SELL_COVERAGE:MARKET_PRICE_REFRESH_ABORTED:"))
  const isRetryableStageFailure = (blocker) =>
    typeof blocker === "string" &&
    !isNonRetryableRecoveryCoverageRefreshFailure(blocker) &&
    (
      RETRYABLE_CONSERVATIVE_SHUTDOWN_FAILURE_PREFIXES.some((prefix) =>
        blocker.startsWith(prefix)
      ) ||
      isRetryableRecoveryPriceRefreshFailure(blocker)
    )
  return failedMarkets.every(({ blockers }) => {
    if (!Array.isArray(blockers) || blockers.length === 0) {
      return false
    }
    const hasRetryableStageFailure = blockers.some(isRetryableStageFailure)
    return hasRetryableStageFailure && blockers.every((blocker) =>
      isRetryableStageFailure(blocker) ||
      RETRYABLE_CONSERVATIVE_SHUTDOWN_DERIVED_BLOCKERS.includes(blocker)
    )
  })
}

function throwIfConservativeShutdownFailureCannotRetry({ failedMarkets } = {}) {
  if (failedMarkets.length > 0 &&
      !isRetryableConservativeShutdownFailure({ failedMarkets })) {
    throwForUnsafeConservativeMarkets({ failedMarkets })
  }
}

function throwForUnsafeConservativeMarkets({ failedMarkets } = {}) {
  if (failedMarkets.length === 0) {
    return
  }
  const blockerSummary = failedMarkets.map(({ symbol,
    blockers }) =>
    `${symbol}: ${blockers.join(", ")}`).join("; ")
  const error = new AggregateError(
    failedMarkets.map(({ symbol,
      blockers }) =>
      createMarketSafetyError({
        symbol,
        blockers,
      })),
    `Conservative shutdown safety could not be proven for every market: ${blockerSummary}`,
  )
  error.code = "CONSERVATIVE_SHUTDOWN_SAFETY_UNPROVEN"
  error.shutdownDiagnostics = Object.freeze({
    strategyId: StrategyId.COIN_GRABBER,
    markets: Object.freeze(failedMarkets),
  })
  throw error
}

async function secureUnsafeMarket({
  engine,
  eventPublisher,
  drainUserDataEvents,
  getShutdownBlockers,
  logger,
  symbol,
  initialDrainBlockers,
  signal,
  stageDiagnostics,
  getPriceRefreshTimeoutMs,
} = {}) {
  try {
    throwIfShutdownAborted(signal)
    const result = await secureMarket({
      engine,
      eventPublisher,
      drainUserDataEvents,
      getShutdownBlockers,
      logger,
      symbol,
      initialDrainBlockers,
      signal,
      stageDiagnostics,
      getPriceRefreshTimeoutMs,
    })
    return {
      symbol,
      result,
    }
  } catch (error) {
    if (signal?.aborted) {
      throw signal.reason ?? error
    }
    return {
      symbol,
      result: {
        ok: false,
        blockers: [error?.code ?? error?.message ?? "MARKET_SAFETY_ASSESSMENT_FAILED"],
        error,
      },
    }
  }
}

async function secureUnsafeMarkets({
  engine,
  snapshot,
  eventPublisher,
  drainUserDataEvents,
  getShutdownBlockers,
  logger,
  initialDrainBlockers,
  forceAllMarkets = false,
  signal,
  stageDiagnostics,
  getPriceRefreshTimeoutMs,
} = {}) {
  const unsafeMarkets = initialDrainBlockers.length > 0 || forceAllMarkets
    ? snapshot.markets
    : snapshot.markets.filter((market) => market.status !== "SAFE_TO_SHUTDOWN")
  const results = await Promise.all(unsafeMarkets.map(({ symbol }) => secureUnsafeMarket({
    engine,
    eventPublisher,
    drainUserDataEvents,
    getShutdownBlockers,
    logger,
    symbol,
    initialDrainBlockers,
    signal,
    stageDiagnostics,
    getPriceRefreshTimeoutMs,
  })))
  const failedMarkets = results
    .filter(({ result }) => result.ok !== true)
    .map(({ symbol,
      result }) => createMarketFailure({
      symbol,
      result,
    }))
  return {
    snapshot: engine.getShutdownSafetySnapshot(),
    failedMarkets,
  }
}

function createSafetyReevaluationLimitFailures({ snapshot } = {}) {
  return snapshot.markets
    .filter((market) => market.status !== "SAFE_TO_SHUTDOWN")
    .map(({ symbol }) => ({
      symbol,
      blockers: [
        `SHUTDOWN_SAFETY_REEVALUATION_LIMIT_EXCEEDED:${MAX_CONSERVATIVE_SHUTDOWN_SAFETY_PASSES_WITHOUT_SIGNAL}`,
      ],
    }))
}


async function prepareConservativeShutdown({
  engine,
  drainUserDataEvents,
  signal,
  stageDiagnostics,
} = {}) {
  throwIfShutdownAborted(signal)
  const initialCancellationBlockers = await runStage({
    stage: "INITIAL_OWNED_BUY_CANCELLATION",
    operation: () => engine.cancelOwnedBuysForShutdown(),
    signal,
    symbol: "*",
    stageDiagnostics,
  })
  const initialDrainBlockers = await drainUserData({
    drainUserDataEvents,
    signal,
    symbol: "*",
    stageDiagnostics,
  })
  throwIfShutdownAborted(signal)
  return {
    initialCancellationBlockers,
    initialDrainBlockers,
  }
}

async function waitForConservativeMarkets({
  engine,
  eventPublisher,
  drainUserDataEvents,
  getShutdownBlockers,
  logger,
  signal,
  stageDiagnostics = new Map(),
  getPriceRefreshTimeoutMs = () => CONSERVATIVE_SHUTDOWN_PRICE_REFRESH_TIMEOUT_MS,
} = {}) {
  const {
    initialCancellationBlockers,
    initialDrainBlockers,
  } = await prepareConservativeShutdown({
    engine,
    drainUserDataEvents,
    signal,
    stageDiagnostics,
  })
  let snapshot = engine.getShutdownSafetySnapshot()
  let failedMarkets = []
  const maxPasses = signal
    ? Number.POSITIVE_INFINITY
    : MAX_CONSERVATIVE_SHUTDOWN_SAFETY_PASSES_WITHOUT_SIGNAL
  for (let pass = 0; pass < maxPasses; pass += 1) {
    throwIfShutdownAborted(signal)
    const result = await secureUnsafeMarkets({
      engine,
      snapshot,
      eventPublisher,
      drainUserDataEvents,
      getShutdownBlockers,
      logger,
      initialDrainBlockers,
      forceAllMarkets: initialCancellationBlockers.length > 0 && pass === 0,
      signal,
      stageDiagnostics,
      getPriceRefreshTimeoutMs,
    })
    ;({ snapshot,
      failedMarkets } = result)
    throwIfShutdownAborted(signal)
    throwIfConservativeShutdownFailureCannotRetry({ failedMarkets })
    if (failedMarkets.length === 0 &&
        snapshot.markets.every((market) => market.status === "SAFE_TO_SHUTDOWN")) {
      return {
        ok: true,
        data: {
          markets: snapshot.markets,
          revision: snapshot.revision,
        },
      }
    }
  }
  return throwForUnsafeConservativeMarkets({
    failedMarkets: failedMarkets.length > 0
      ? failedMarkets
      : createSafetyReevaluationLimitFailures({ snapshot }),
  })
}

async function waitForShutdownGate({ engine, signal, stageDiagnostics } = {}) {
  if (typeof engine.waitForShutdownGate !== "function") {
    return
  }
  const stage = "WAIT_FOR_SHUTDOWN_GATE"
  updateStageDiagnostics({
    stageDiagnostics,
    symbol: "*",
    stage,
    status: "STARTED",
  })
  try {
    throwIfShutdownAborted(signal)
    await awaitWithShutdownSignal({
      operation: () => engine.waitForShutdownGate(),
      signal,
    })
    throwIfShutdownAborted(signal)
    updateStageDiagnostics({
      stageDiagnostics,
      symbol: "*",
      stage,
      status: "COMPLETED",
    })
  } catch (error) {
    updateStageDiagnostics({
      stageDiagnostics,
      symbol: "*",
      stage,
      status: signal?.aborted ? "ABORTED" : "FAILED",
      error: signal?.reason ?? error,
    })
    throw error
  }
}

/**
 * Conservative owns BUY cancellation, fill/commission reconciliation and
 * recovery SELL coverage. The application coordinator only waits for this proof.
 */
function createWaitUntilSafe({
  engine,
  eventPublisher,
  drainUserDataEvents,
  getShutdownBlockers,
  logger,
  stageDiagnostics,
  now = Date.now,
} = {}) {
  return async function waitUntilSafe({
    signal,
    timeoutMs = CONSERVATIVE_SHUTDOWN_PRICE_REFRESH_TIMEOUT_MS,
    now: participantNow = now,
  } = {}) {
    const deadlineAt = participantNow() + timeoutMs
    const getPriceRefreshTimeoutMs = () => Math.max(1, deadlineAt - participantNow())
    await waitForShutdownGate({
      engine,
      signal,
      stageDiagnostics,
    })
    throwIfShutdownAborted(signal)
    return waitForConservativeMarkets({
      engine,
      eventPublisher,
      drainUserDataEvents,
      getShutdownBlockers,
      logger,
      signal,
      stageDiagnostics,
      getPriceRefreshTimeoutMs,
    })
  }
}

function createConservativeSafetySnapshot({ engine,
  stageDiagnostics } = {}) {
  const snapshot = engine.getShutdownSafetySnapshot()
  const orders = typeof engine.getOrders === "function" ? engine.getOrders() : []
  return Object.freeze({
    ...snapshot,
    strategyId: StrategyId.COIN_GRABBER,
    markets: Object.freeze(snapshot.markets.map((market) => {
      const marketStages = stageDiagnostics.get(market.symbol) ?? {}
      const globalStages = stageDiagnostics.get("*") ?? {}
      const pendingOrders = orders
        .filter((order) =>
          order.market?.symbol === market.symbol &&
          ["PENDING", "UNKNOWN", "OPEN", "PARTIALLY_FILLED", "NEW", "PARTIAL"].includes(order.status))
        .map((order) => Object.freeze({
          clientOrderId: order.clientOrderId,
          brokerOrderId: order.brokerOrderId ?? null,
          side: order.side,
          status: order.status,
          remainingQuantity: order.remainingQuantity?.amount ?? null,
        }))
      return Object.freeze({
        ...market,
        lastSuccessfulStep: marketStages.lastSuccessfulStep ?? globalStages.lastSuccessfulStep ?? null,
        currentOperation: marketStages.currentOperation ?? globalStages.currentOperation ?? null,
        operationStatus: marketStages.operationStatus ?? globalStages.operationStatus ?? null,
        missingEvidence: Object.freeze([...market.blockers]),
        marketSafetyDiagnostics: market.diagnostics ?? null,
        pendingOrders: Object.freeze(pendingOrders),
        nestedError: marketStages.lastError ?? globalStages.lastError ?? null,
      })
    })),
  })
}

export function createConservativeShutdownParticipant({
  engine,
  eventPublisher,
  drainUserDataEvents = async () => {},
  getShutdownBlockers = () => [],
  logger,
  shutdownCorrelationId,
  now = Date.now,
} = {}) {
  if (!engine) {
    throw new TypeError("Conservative shutdown participant requires its trading engine")
  }
  const stageDiagnostics = new Map()
  stageDiagnostics.logger = logger
  stageDiagnostics.shutdownCorrelationId = shutdownCorrelationId ?? null
  stageDiagnostics.startedAt = new Map()
  return Object.freeze({
    strategyId: StrategyId.COIN_GRABBER,
    beginShutdown: () => engine.beginShutdown(),
    waitUntilSafe: createWaitUntilSafe({
      engine,
      eventPublisher,
      drainUserDataEvents,
      getShutdownBlockers,
      logger,
      stageDiagnostics,
      now,
    }),
    isSafeToShutdown: () => engine.getShutdownSafetySnapshot().markets
      .every((market) => market.status === "SAFE_TO_SHUTDOWN"),
    getSafetySnapshot: () => createConservativeSafetySnapshot({
      engine,
      stageDiagnostics,
    }),
  })
}
