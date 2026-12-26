import { randomUUID } from "node:crypto"
import { defaultLogger } from "@coinzilla/utils"
import { synchronizeAccountHistory } from "../../use-cases/synchronize-account-history/index.js"
import { resolveBrokerHistoryCapabilities } from "../../use-cases/synchronize-account-history/helpers/resolve-broker-history-capabilities.js"
import { assertLedgerExecutionRepository } from "../application/ports/ledger-execution-repository.js"
import { assertLedgerOrderHistoryRepository } from "../application/ports/ledger-order-history-repository.js"
import { assertLedgerHistoryCursorRepository } from "../application/ports/ledger-history-cursor-repository.js"

const VALID_ENVIRONMENTS = new Set(["testnet", "live"])

function resolveScope({ providerIdentity, environment } = {}) {
  if (!VALID_ENVIRONMENTS.has(environment)) {
    throw new TypeError("Ledger synchronization environment must be testnet or live")
  }
  const identity = {}
  for (const field of ["providerType", "providerInstanceId", "accountId"]) {
    const value = providerIdentity?.[field]
    if (typeof value !== "string" || value.trim() === "" || value !== value.trim()) {
      throw new TypeError(["Ledger synchronization requires a stable ", field].join(""))
    }
    identity[field] = value
  }
  return Object.freeze({
    environment,
    providerIdentity: Object.freeze(identity),
  })
}

function createScopeKey({ scope } = {}) {
  return JSON.stringify([
    scope.environment,
    scope.providerIdentity.providerType,
    scope.providerIdentity.providerInstanceId,
    scope.providerIdentity.accountId,
  ])
}

function validateBrokerHistoryReaders({ broker } = {}) {
  const requiredMethods = [
    "getCanonicalOrderHistory",
    "getCanonicalOrder",
    "getFills",
  ]
  const hasAllReaders = requiredMethods.every((method) => typeof broker?.[method] === "function")
  if (!hasAllReaders) {
    throw new TypeError("Ledger synchronization requires canonical broker order and fill readers (order-history and order-lookup); current open-order snapshots are optional")
  }
}

function validateMarketMetadataReader({ getMarketMetadata } = {}) {
  if (typeof getMarketMetadata !== "function") {
    throw new TypeError("Ledger synchronization requires canonical market metadata for configured symbols")
  }
}

function validateConfiguredSymbols({ symbols } = {}) {
  const validSymbols = Array.isArray(symbols)
    && symbols.length > 0
    && symbols.every((symbol) => typeof symbol === "string" && symbol.trim() !== "")
  if (!validSymbols) {
    throw new TypeError("Ledger synchronization requires configured market symbols")
  }
  if (new Set(symbols).size !== symbols.length) {
    throw new TypeError("Ledger synchronization market symbols must be unique")
  }
}

function validateRebuildOption({ forceRebuild } = {}) {
  if (forceRebuild !== undefined && typeof forceRebuild !== "boolean") {
    throw new TypeError("Ledger synchronization forceRebuild must be a boolean")
  }
}

function validateSynchronizationInput({ input } = {}) {
  validateBrokerHistoryReaders({
    broker: input?.broker,
  })
  validateMarketMetadataReader({
    getMarketMetadata: input?.getMarketMetadata,
  })
  validateConfiguredSymbols({
    symbols: input?.symbols,
  })
  validateRebuildOption({
    forceRebuild: input?.forceRebuild,
  })
}

function toNullableStatusValue(value) {
  return value ?? null
}

function createLastPersistedOrderFields(status = {}) {
  return {
    lastPersistedOrderId: toNullableStatusValue(status.lastPersistedOrderId),
    lastPersistedOrderMarket: toNullableStatusValue(status.lastPersistedOrderMarket),
  }
}

function createStatusProgressFields({ diagnostics = {}, counters = {} } = {}) {
  return {
    marketsAttempted: Object.freeze([...(diagnostics.marketsAttempted ?? [])]),
    marketsQueried: Object.freeze([...(diagnostics.marketsQueried ?? [])]),
    marketsFailed: Object.freeze([...(diagnostics.marketsFailed ?? [])]),
    ordersObserved: diagnostics.ordersObserved ?? 0,
    fillsObserved: diagnostics.fillsObserved ?? 0,
    fillsPersisted: diagnostics.fillsPersisted ?? 0,
    executionsInserted: counters.executionsInserted ?? 0,
    executionsDuplicate: counters.executionsDuplicate ?? 0,
    currentMarket: diagnostics.currentMarket ?? null,
    ...createLastPersistedOrderFields(diagnostics),
    lastPersistedTradeId: diagnostics.lastPersistedTradeId ?? null,
    lastExecutedAt: diagnostics.lastExecutedAt ?? null,
  }
}

function createRunningStatus({
  runId,
  startedAt,
  diagnostics = {},
  counters = {},
  lastSuccessfulSyncAt = null,
} = {}) {
  return Object.freeze({
    runId,
    status: "running",
    startedAt: new Date(startedAt).toISOString(),
    completedAt: null,
    ...createStatusProgressFields({
      diagnostics,
      counters,
    }),
    lastSuccessfulSyncAt,
    errorCode: null,
  })
}

function resolveSynchronizationErrors({ result } = {}) {
  return Array.isArray(result?.errors)
    ? result.errors.filter((error) => error !== null && error !== undefined)
    : []
}

function resolveSynchronizationError({ result } = {}) {
  const errors = resolveSynchronizationErrors({ result })
  if (errors.length === 1) {
    return errors[0]
  }
  if (errors.length > 1) {
    return new AggregateError(errors, "Ledger account-history synchronization failed")
  }
  return undefined
}

function resolveSynchronizationResultErrorCode({ result } = {}) {
  return resolveSynchronizationErrors({ result })
    .find((error) => typeof error?.code === "string")?.code ?? null
}

function resolveDiagnostics({ result } = {}) {
  if (result?.ok === true) {
    return result.data ?? {}
  }
  return resolveSynchronizationErrors({ result })
    .find((error) => error?.historyDiagnostics)?.historyDiagnostics ?? {}
}

function resolveFinalStatus({ result, diagnostics } = {}) {
  if (result?.ok === true) {
    return "completed"
  }
  return Array.isArray(diagnostics.marketsQueried) && diagnostics.marketsQueried.length > 0
    ? "partially_completed"
    : "failed"
}

function createFillRepository({ scope, counters, positionRepositories, orderRepository } = {}) {
  return Object.freeze({
    upsertPage: async ({ canonicalFills, environment, lastTradeId, lastExecutedAt, updatedAt } = {}) => {
      if (!Array.isArray(canonicalFills) || canonicalFills.length === 0
        || environment !== scope.environment) {
        throw new TypeError("Ledger compact fill-page persistence requires canonical fills in the active environment")
      }
      const [{ market }] = canonicalFills
      const writes = await Promise.allSettled(positionRepositories.map((positionRepository) =>
        positionRepository.applyFillPage({
          scope: { providerIdentity: scope.providerIdentity,
environment },
          market,
          lastTradeId,
          lastExecutedAt,
          updatedAt,
          fills: canonicalFills,
        })))
      const failures = writes.filter((result) => result.status === "rejected")
      if (failures.length > 0) {
        const error = new AggregateError(failures.map((result) => result.reason),
          "Ledger compact position page did not persist to every available store")
        error.code = "LEDGER_COMPACT_DUAL_STORE_WRITE_FAILED"
        throw error
      }
      await orderRepository.applyFillPage({ fills: canonicalFills })
      const applied = writes.some((result) => result.value?.applied === true)
      if (applied) {counters.executionsInserted += canonicalFills.length}
      else {counters.executionsDuplicate += canonicalFills.length}
      return Object.freeze({ applied,
stores: Object.freeze(writes.map((result) => result.value)) })
    },
  })
}

function createCompletedStatusDiagnosticFields({ diagnostics = {} } = {}) {
  const fields = {}
  if (diagnostics.openOrdersSnapshotAvailable === false) {
    fields.openOrdersSnapshotAvailable = false
  }
  if (Array.isArray(diagnostics.failures) && diagnostics.failures.length > 0) {
    fields.historyDiagnostics = Object.freeze({ ...diagnostics })
  }
  return fields
}

function createCompletedStatus({
  runId,
  startedAt,
  completedAt,
  status,
  diagnostics = {},
  counters = {},
  errorCode,
  lastSuccessfulSyncAt = null,
} = {}) {
  const completedAtIso = new Date(completedAt).toISOString()
  return Object.freeze({
    runId,
    status,
    startedAt: new Date(startedAt).toISOString(),
    completedAt: completedAtIso,
    ...createStatusProgressFields({
      diagnostics,
      counters,
    }),
    lastSuccessfulSyncAt: status === "completed" ? completedAtIso : lastSuccessfulSyncAt,
    errorCode: errorCode ?? null,
    ...createCompletedStatusDiagnosticFields({ diagnostics }),
  })
}

function createFailedStatus({
  runId,
  startedAt,
  completedAt,
  counters,
  errorCode,
  lastSuccessfulSyncAt,
} = {}) {
  return createCompletedStatus({
    runId,
    startedAt,
    completedAt,
    status: "failed",
    diagnostics: {},
    counters,
    errorCode: errorCode ?? "LEDGER_SYNCHRONIZATION_FAILED",
    lastSuccessfulSyncAt,
  })
}

function describeSynchronizationErrorChain(error) {
  const pending = [error]
  const chain = []
  while (pending.length > 0 && chain.length < 8) {
    const current = pending.shift()
    if (!current) {
      continue
    }
    chain.push({
      name: current.name ?? "Error",
      code: current.code ?? null,
    })
    if (current.cause) {
      pending.push(current.cause)
    }
    if (Array.isArray(current.errors)) {
      pending.push(...current.errors)
    }
  }
  return chain
}

function createSynchronizationStatusFields(status = {}) {
  return {
    status: status.status ?? "running",
    marketsAttempted: status.marketsAttempted ?? [],
    marketsQueried: status.marketsQueried ?? [],
    marketsFailed: status.marketsFailed ?? [],
    ordersObserved: status.ordersObserved ?? 0,
    fillsObserved: status.fillsObserved ?? 0,
    fillsPersisted: status.fillsPersisted ?? 0,
    executionsInserted: status.executionsInserted ?? 0,
    executionsDuplicate: status.executionsDuplicate ?? 0,
    currentMarket: status.currentMarket ?? null,
    ...createLastPersistedOrderFields(status),
    lastPersistedTradeId: status.lastPersistedTradeId ?? null,
    lastExecutedAt: status.lastExecutedAt ?? null,
    lastSuccessfulSyncAt: status.lastSuccessfulSyncAt ?? null,
  }
}function resolveSynchronizationErrorCode({ status, error } = {}) {
  return status?.errorCode ?? error?.code ?? null
}

function logSynchronizationStart({ logger, input, scope, runId, startedAt, now } = {}) {
  logSynchronizationEvent({
    logger,
    level: "info",
    message: "Ledger history synchronization started",
    input,
    scope,
    status: createRunningStatus({
      runId,
      startedAt,
    }),
    startedAt,
    now,
  })
}

function createSynchronizationLogEntry({ message, input, scope, status, startedAt, now, error } = {}) {
  const entry = {
    message,
    component: "ledger-history-sync",
    runId: status?.runId,
    environment: scope.environment,
    ...scope.providerIdentity,
    symbols: [...input.symbols],
    durationMs: Math.max(0, now() - startedAt),
    ...createSynchronizationStatusFields(status),
    errorCode: resolveSynchronizationErrorCode({
      status,
      error,
    }),
  }
  if (error !== undefined) {
    entry.errorName = error?.name ?? "Error"
    entry.causeChain = describeSynchronizationErrorChain(error)
  }
  return entry
}

function logSynchronizationEvent({ logger, level, ...details } = {}) {
  try {
    logger?.[level]?.(createSynchronizationLogEntry(details))
  } catch {
    // Ledger diagnostics must never interrupt broker-history synchronization.
  }
}

function logSynchronizationOutcome({ logger, input, scope, status, startedAt, now, result } = {}) {
  let level = "error"
  let message = "Ledger history synchronization failed"
  if (status.status === "completed") {
    level = "info"
    message = "Ledger history synchronization completed"
  } else if (status.status === "partially_completed") {
    level = "warn"
    message = "Ledger history synchronization partially completed"
  }
  logSynchronizationEvent({
    logger,
    level,
    message,
    input,
    scope,
    status,
    startedAt,
    now,
    error: resolveSynchronizationError({ result }),
  })
}

async function saveStatus({ executionRepository, scope, status } = {}) {
  await executionRepository.saveSyncStatus({
    scope,
    status,
  })
}

function createProgressStatusObserver({
  input,
  scope,
  runId,
  startedAt,
  executionRepository,
  counters,
  lastSuccessfulSyncAt,
  now,
  logger,
} = {}) {
  return async (diagnostics) => {
    const status = createRunningStatus({
      runId,
      startedAt,
      diagnostics,
      counters,
      lastSuccessfulSyncAt,
    })
    try {
      await saveStatus({
        executionRepository,
        scope,
        status,
      })
    } catch (error) {
      logSynchronizationEvent({
        logger,
        level: "warn",
        message: "Ledger history synchronization progress could not be persisted",
        input,
        scope,
        status,
        startedAt,
        now,
        error,
      })
    }
  }
}

async function runAccountHistorySynchronization({
  input,
  scope,
  runId,
  startedAt,
  executionRepository,
  orderRepository,
  cursorRepository,
  positionRepositories,
  counters,
  lastSuccessfulSyncAt,
  synchronizeAccountHistoryUseCase,
  now,
  logger,
} = {}) {
  return synchronizeAccountHistoryUseCase({
    broker: input.broker,
    getMarketMetadata: input.getMarketMetadata,
    symbols: input.symbols,
    forceRebuild: input.forceRebuild === true,
    providerIdentity: scope.providerIdentity,
    environment: scope.environment,
    orderRepository,
    fillRepository: createFillRepository({
      scope,
      counters,
      positionRepositories,
      orderRepository,
    }),
    cursorRepository,
    now,
    skipOpenOrdersSnapshot: input.skipOpenOrdersSnapshot
      ?? resolveBrokerHistoryCapabilities({ broker: input.broker }).skipOpenOrdersSnapshot,
    onProgress: createProgressStatusObserver({
      input,
      scope,
      runId,
      startedAt,
      executionRepository,
      counters,
      lastSuccessfulSyncAt,
      now,
      logger,
    }),
  })
}

async function handleSynchronizationFailure({
  error,
  executionRepository,
  scope,
  input,
  runId,
  startedAt,
  counters,
  lastSuccessfulSyncAt,
  now,
  logger,
} = {}) {
  const status = createFailedStatus({
    runId,
    startedAt,
    completedAt: now(),
    counters,
    errorCode: error?.code,
    lastSuccessfulSyncAt,
  })
  let statusPersistenceError
  try {
    await saveStatus({
      executionRepository,
      scope,
      status,
    })
  } catch (failure) {
    statusPersistenceError = failure
    logSynchronizationEvent({
      logger,
      level: "error",
      message: "Ledger synchronization failure status could not be persisted",
      input,
      scope,
      status,
      startedAt,
      now,
      error: failure,
    })
  }
  logSynchronizationEvent({
    logger,
    level: "error",
    message: "Ledger history synchronization failed unexpectedly",
    input,
    scope,
    status,
    startedAt,
    now,
    error: statusPersistenceError
      ? new AggregateError([error, statusPersistenceError], "Ledger synchronization and failure-status persistence failed", { cause: error })
      : error,
  })
  return status
}function resolveFinalStatusErrorCode({ result, missingRequiredStores } = {}) {
  if (result?.ok !== true) {
    return resolveSynchronizationResultErrorCode({ result })
  }
  return missingRequiredStores.length > 0 ? "LEDGER_REQUIRED_STORE_UNAVAILABLE" : null
}

function createStatusFromSynchronization({
  result,
  runId,
  startedAt,
  counters,
  lastSuccessfulSyncAt,
  missingRequiredStores = [],
  now,
} = {}) {
  const diagnostics = resolveDiagnostics({ result })
  const resolvedStatus = resolveFinalStatus({ result,
diagnostics })
  const status = result?.ok === true && missingRequiredStores.length > 0
    ? "partially_completed"
    : resolvedStatus
  const completed = createCompletedStatus({
    runId,
    startedAt,
    completedAt: now(),
    status,
    diagnostics,
    counters,
    errorCode: resolveFinalStatusErrorCode({
      result,
      missingRequiredStores,
    }),
    lastSuccessfulSyncAt,
  })
  return Object.freeze({
    ...completed,
    missingRequiredStores: Object.freeze([...missingRequiredStores]),
  })
}async function runAndPersistSynchronization({
  input,
  scope,
  runId,
  startedAt,
  counters,
  lastSuccessfulSyncAt,
  missingRequiredStores,
  executionRepository,
  orderRepository,
  cursorRepository,
  positionRepositories,
  synchronizeAccountHistoryUseCase,
  now,
  logger,
} = {}) {
  const result = await runAccountHistorySynchronization({
    input,
    scope,
    runId,
    startedAt,
    executionRepository,
    orderRepository,
    cursorRepository,
    positionRepositories,
    counters,
    lastSuccessfulSyncAt,
    synchronizeAccountHistoryUseCase,
    now,
    logger,
  })
  const status = createStatusFromSynchronization({
    result,
    runId,
    startedAt,
    counters,
    lastSuccessfulSyncAt,
    missingRequiredStores,
    now,
  })
  await saveStatus({
    executionRepository,
    scope,
    status,
  })
  logSynchronizationOutcome({
    logger,
    input,
    scope,
    status,
    startedAt,
    now,
    result,
  })
  return status
}

async function initializeSynchronizationStatus({
  executionRepository,
  scope,
  runId,
  startedAt,
} = {}) {
  const previousStatus = await executionRepository.getSyncStatus({ scope })
  const lastSuccessfulSyncAt = previousStatus?.lastSuccessfulSyncAt
    ?? (previousStatus?.status === "completed" ? previousStatus.completedAt : null)
  await saveStatus({
    executionRepository,
    scope,
    status: createRunningStatus({
      runId,
      startedAt,
      lastSuccessfulSyncAt,
    }),
  })
  return lastSuccessfulSyncAt
}

function createExecutionCounters() {
  return {
    executionsInserted: 0,
    executionsDuplicate: 0,
  }
}

function logSynchronizationRunStarted({ logger, input, scope, runId, startedAt, now } = {}) {
  logSynchronizationStart({
    logger,
    input,
    scope,
    runId,
    startedAt,
    now,
  })
}

async function prepareSynchronizationRun({
  logger,
  input,
  scope,
  runId,
  startedAt,
  now,
  executionRepository,
} = {}) {
  logSynchronizationRunStarted({
    logger,
    input,
    scope,
    runId,
    startedAt,
    now,
  })
  return initializeSynchronizationStatus({
    executionRepository,
    scope,
    runId,
    startedAt,
  })
}

async function executeSynchronization({
  input,
  scope,
  runId,
  missingRequiredStores,
  executionRepository,
  orderRepository,
  cursorRepository,
  positionRepositories,
  synchronizeAccountHistoryUseCase,
  now,
  logger,
} = {}) {
  const startedAt = now()
  const counters = createExecutionCounters()
  let lastSuccessfulSyncAt = null
  const runContext = {
    logger,
    input,
    scope,
    runId,
    startedAt,
    now,
    executionRepository,
  }
  try {
    lastSuccessfulSyncAt = await prepareSynchronizationRun(runContext)
    return await runAndPersistSynchronization({
      input,
      scope,
      runId,
      startedAt,
      counters,
      lastSuccessfulSyncAt,
      missingRequiredStores,
      executionRepository,
      orderRepository,
      cursorRepository,
      positionRepositories,
      synchronizeAccountHistoryUseCase,
      now,
      logger,
    })
  } catch (error) {
    return handleSynchronizationFailure({
      error,
      executionRepository,
      scope,
      input,
      runId,
      startedAt,
      counters,
      lastSuccessfulSyncAt,
      now,
      logger,
    })
  }
}
function assertSynchronizationDependencies({
  executionRepository,
  orderRepository,
  cursorRepository,
  positionRepositories,
  synchronizeAccountHistoryUseCase,
  now,
  idFactory,
} = {}) {
  assertLedgerExecutionRepository({ repository: executionRepository })
  assertLedgerOrderHistoryRepository({ repository: orderRepository })
  assertLedgerHistoryCursorRepository({ repository: cursorRepository })
  if (!Array.isArray(positionRepositories) || positionRepositories.length === 0
    || positionRepositories.some((repository) => typeof repository?.applyFillPage !== "function")) {
    throw new TypeError("Ledger synchronization requires at least one compact position repository implementing applyFillPage(...)")
  }
  if (typeof synchronizeAccountHistoryUseCase !== "function"
    || typeof now !== "function"
    || typeof idFactory !== "function") {
    throw new TypeError("Ledger synchronization requires valid use-case, clock and ID dependencies")
  }
}

/**
 * Coordinate one-shot account-history synchronization and durable Ledger status.
 *
 * The in-process guard is scoped by environment/provider instance/provider type/
 * account. Persisted execution identity provides idempotency across retries.
 */
function createSynchronizationStarter({
  activeRuns,
  missingRequiredStores,
  executionRepository,
  orderRepository,
  cursorRepository,
  positionRepositories,
  synchronizeAccountHistoryUseCase,
  now,
  idFactory,
  logger,
} = {}) {
  return function start(input = {}) {
    validateSynchronizationInput({ input })
    const scope = resolveScope(input)
    const key = createScopeKey({ scope })
    const activeRun = activeRuns.get(key)
    if (activeRun) {
      return Object.freeze({
        status: "already_running",
        runId: activeRun.runId,
      })
    }
    const runId = idFactory()
    const promise = executeSynchronization({
      input,
      scope,
      runId,
      missingRequiredStores,
      executionRepository,
      orderRepository,
      cursorRepository,
      positionRepositories,
      synchronizeAccountHistoryUseCase,
      now,
      logger,
    })
    activeRuns.set(key, {
      runId,
      promise,
    })
    promise.finally(() => {
      if (activeRuns.get(key)?.promise === promise) {
        activeRuns.delete(key)
      }
    }).catch(() => {})
    return Object.freeze({
      status: "running",
      runId,
    })
  }
}

function createSynchronizationWaiter({ start, activeRuns, executionRepository } = {}) {
  return async function synchronize(input = {}) {
    const started = start(input)
    if (started.status === "already_running") {
      return started
    }
    const scope = resolveScope(input)
    const activeRun = activeRuns.get(createScopeKey({ scope }))
    return activeRun ? activeRun.promise : executionRepository.getSyncStatus({ scope })
  }
}

function createSynchronizationStatusReader({ executionRepository } = {}) {
  return async function getStatus(input = {}) {
    const scope = resolveScope(input)
    return executionRepository.getSyncStatus({ scope })
  }
}

/**
 * Coordinate one-shot account-history synchronization and durable Ledger status.
 *
 * The in-process guard is scoped by environment/provider instance/provider type/
 * account. Persisted execution identity provides idempotency across retries.
 */
export function createLedgerSynchronization({
  executionRepository,
  missingRequiredStores = [],
  orderRepository,
  cursorRepository,
  positionRepositories,
  synchronizeAccountHistoryUseCase = synchronizeAccountHistory,
  now = Date.now,
  idFactory = randomUUID,
  logger = defaultLogger,
} = {}) {
  assertSynchronizationDependencies({
    executionRepository,
    orderRepository,
    cursorRepository,
    positionRepositories,
    synchronizeAccountHistoryUseCase,
    now,
    idFactory,
  })
  const activeRuns = new Map()
  const start = createSynchronizationStarter({
    activeRuns,
    missingRequiredStores,
    executionRepository,
    orderRepository,
    cursorRepository,
    positionRepositories,
    synchronizeAccountHistoryUseCase,
    now,
    idFactory,
    logger,
  })
  const synchronize = createSynchronizationWaiter({
    start,
    activeRuns,
    executionRepository,
  })
  const getStatus = createSynchronizationStatusReader({
    executionRepository,
  })
  return Object.freeze({
    start,
    synchronize,
    getStatus,
  })
}
