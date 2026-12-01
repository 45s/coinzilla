import { randomUUID } from "node:crypto"
import { defaultLogger } from "@coinzilla/utils"
import { synchronizeAccountHistory } from "../synchronize-account-history/index.js"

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

function validateSynchronizationInput({ input } = {}) {
  if (typeof input?.broker?.getCanonicalOrderHistory !== "function"
    || typeof input?.broker?.getFills !== "function") {
    throw new TypeError("Ledger synchronization requires canonical broker order and fill readers")
  }
  if (!Array.isArray(input.symbols) || input.symbols.length === 0
    || input.symbols.some((symbol) => typeof symbol !== "string" || symbol.trim() === "")) {
    throw new TypeError("Ledger synchronization requires configured market symbols")
  }
  if (new Set(input.symbols).size !== input.symbols.length) {
    throw new TypeError("Ledger synchronization market symbols must be unique")
  }
}

function createRunningStatus({ runId, startedAt } = {}) {
  return Object.freeze({
    runId,
    status: "running",
    startedAt: new Date(startedAt).toISOString(),
    completedAt: null,
    marketsAttempted: Object.freeze([]),
    marketsQueried: Object.freeze([]),
    marketsFailed: Object.freeze([]),
    ordersObserved: 0,
    fillsObserved: 0,
    fillsPersisted: 0,
    executionsInserted: 0,
    executionsDuplicate: 0,
    errorCode: null,
  })
}

function resolveDiagnostics({ result } = {}) {
  return result?.ok === true
    ? result.data ?? {}
    : result?.error?.historyDiagnostics ?? {}
}

function resolveFinalStatus({ result, diagnostics } = {}) {
  if (result?.ok === true) {
    return "completed"
  }
  return Array.isArray(diagnostics.marketsQueried) && diagnostics.marketsQueried.length > 0
    ? "partially_completed"
    : "failed"
}

function createFillRepository({ executionRepository, scope, counters } = {}) {
  async function upsert({ canonicalFill, environment } = {}) {
    if (!canonicalFill || environment !== scope.environment) {
      throw new TypeError("Ledger fill persistence requires a canonical fill in the active environment")
    }
    const result = await executionRepository.upsertExecution({
      fill: canonicalFill,
      environment,
    })
    if (result?.inserted === true) {
      counters.executionsInserted += 1
    } else {
      counters.executionsDuplicate += 1
    }
    return result
  }
  return Object.freeze({ upsert })
}

function createCompletedStatus({ runId, startedAt, completedAt, status, diagnostics, counters, errorCode } = {}) {
  return Object.freeze({
    runId,
    status,
    startedAt: new Date(startedAt).toISOString(),
    completedAt: new Date(completedAt).toISOString(),
    marketsAttempted: Object.freeze([...(diagnostics.marketsAttempted ?? [])]),
    marketsQueried: Object.freeze([...(diagnostics.marketsQueried ?? [])]),
    marketsFailed: Object.freeze([...(diagnostics.marketsFailed ?? [])]),
    ordersObserved: diagnostics.ordersObserved ?? 0,
    fillsObserved: diagnostics.fillsObserved ?? 0,
    fillsPersisted: diagnostics.fillsPersisted ?? 0,
    executionsInserted: counters.executionsInserted,
    executionsDuplicate: counters.executionsDuplicate,
    errorCode: errorCode ?? null,
  })
}

function createFailedStatus({ runId, startedAt, completedAt, counters, errorCode } = {}) {
  return createCompletedStatus({
    runId,
    startedAt,
    completedAt,
    status: "failed",
    diagnostics: {},
    counters,
    errorCode: errorCode ?? "LEDGER_SYNCHRONIZATION_FAILED",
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
  }
}

function resolveSynchronizationErrorCode({ status, error } = {}) {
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
    error: result?.error,
  })
}

async function saveStatus({ executionRepository, scope, status } = {}) {
  await executionRepository.saveSyncStatus({
    scope,
    status,
  })
}

async function runAccountHistorySynchronization({
  input,
  scope,
  executionRepository,
  orderRepository,
  cursorRepository,
  counters,
  synchronizeAccountHistoryUseCase,
} = {}) {
  return synchronizeAccountHistoryUseCase({
    broker: input.broker,
    symbols: input.symbols,
    providerIdentity: scope.providerIdentity,
    environment: scope.environment,
    orderRepository,
    fillRepository: createFillRepository({
      executionRepository,
      scope,
      counters,
    }),
    cursorRepository,
  })
}

async function handleSynchronizationFailure({ error, executionRepository, scope, input, runId, startedAt, counters, now, logger } = {}) {
  const status = createFailedStatus({
    runId,
    startedAt,
    completedAt: now(),
    counters,
    errorCode: error?.code,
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
}

function createStatusFromSynchronization({ result, runId, startedAt, counters, now } = {}) {
  const diagnostics = resolveDiagnostics({ result })
  return createCompletedStatus({
    runId,
    startedAt,
    completedAt: now(),
    status: resolveFinalStatus({
      result,
      diagnostics,
    }),
    diagnostics,
    counters,
    errorCode: result?.ok === true ? null : result?.error?.code,
  })
}

async function runAndPersistSynchronization({
  input,
  scope,
  runId,
  startedAt,
  counters,
  executionRepository,
  orderRepository,
  cursorRepository,
  synchronizeAccountHistoryUseCase,
  now,
  logger,
} = {}) {
  const result = await runAccountHistorySynchronization({
    input,
    scope,
    executionRepository,
    orderRepository,
    cursorRepository,
    counters,
    synchronizeAccountHistoryUseCase,
  })
  const status = createStatusFromSynchronization({
    result,
    runId,
    startedAt,
    counters,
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

async function executeSynchronization({
  input,
  scope,
  runId,
  executionRepository,
  orderRepository,
  cursorRepository,
  synchronizeAccountHistoryUseCase,
  now,
  logger,
} = {}) {
  const startedAt = now()
  const counters = {
    executionsInserted: 0,
    executionsDuplicate: 0,
  }
  logSynchronizationStart({
    logger,
    input,
    scope,
    runId,
    startedAt,
    now,
  })
  try {
    await saveStatus({
      executionRepository,
      scope,
      status: createRunningStatus({
        runId,
        startedAt,
      }),
    })
    return await runAndPersistSynchronization({
      input,
      scope,
      runId,
      startedAt,
      counters,
      executionRepository,
      orderRepository,
      cursorRepository,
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
      now,
      logger,
    })
  }
}

function assertPort({ port, methods, name } = {}) {
  for (const method of methods) {
    if (typeof port?.[method] !== "function") {
      throw new TypeError(["Ledger synchronization requires ", name].join(""))
    }
  }
}

function assertSynchronizationDependencies({
  executionRepository,
  orderRepository,
  cursorRepository,
  synchronizeAccountHistoryUseCase,
  now,
  idFactory,
} = {}) {
  assertPort({
    port: executionRepository,
    methods: ["upsertExecution", "saveSyncStatus", "getSyncStatus"],
    name: "an execution and status repository",
  })
  assertPort({
    port: orderRepository,
    methods: ["upsertHistorical", "findByExchangeOrderIdentity", "getOldestPendingOrderId"],
    name: "an order-history repository",
  })
  assertPort({
    port: cursorRepository,
    methods: ["get", "saveOrderCursor", "saveTradeCursor"],
    name: "a history cursor repository",
  })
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
  executionRepository,
  orderRepository,
  cursorRepository,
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
      executionRepository,
      orderRepository,
      cursorRepository,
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
  orderRepository,
  cursorRepository,
  synchronizeAccountHistoryUseCase = synchronizeAccountHistory,
  now = Date.now,
  idFactory = randomUUID,
  logger = defaultLogger,
} = {}) {
  assertSynchronizationDependencies({
    executionRepository,
    orderRepository,
    cursorRepository,
    synchronizeAccountHistoryUseCase,
    now,
    idFactory,
  })
  const activeRuns = new Map()
  const start = createSynchronizationStarter({
    activeRuns,
    executionRepository,
    orderRepository,
    cursorRepository,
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
