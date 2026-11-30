import { randomUUID } from "node:crypto"
import { synchronizeAccountHistory } from "../synchronize-account-history/index.js"

const VALID_ENVIRONMENTS = new Set(["testnet", "live"])

function resolveScope({ providerIdentity, environment } = {}) {
  if (!VALID_ENVIRONMENTS.has(environment)) {
    throw new TypeError("Ledger synchronization environment must be testnet or live")
  }
  for (const field of ["providerType", "providerInstanceId", "accountId"]) {
    const value = providerIdentity?.[field]
    if (typeof value !== "string" || value.trim() === "" || value !== value.trim()) {
      throw new TypeError(`Ledger synchronization requires a stable ${field}`)
    }
  }
  return Object.freeze({
    environment,
    providerIdentity: Object.freeze({
      providerType: providerIdentity.providerType,
      providerInstanceId: providerIdentity.providerInstanceId,
      accountId: providerIdentity.accountId,
    }),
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

async function saveFinalStatus({ executionRepository, scope, status } = {}) {
  await executionRepository.saveSyncStatus({
    scope,
    status,
  })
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
} = {}) {
  const startedAt = now()
  const counters = {
    executionsInserted: 0,
    executionsDuplicate: 0,
  }
  const runningStatus = createRunningStatus({
    runId,
    startedAt,
  })
  await executionRepository.saveSyncStatus({
    scope,
    status: runningStatus,
  })
  try {
    const result = await synchronizeAccountHistoryUseCase({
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
    const diagnostics = resolveDiagnostics({ result })
    const status = createCompletedStatus({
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
    await saveFinalStatus({
      executionRepository,
      scope,
      status,
    })
    return status
  } catch (error) {
    const status = createFailedStatus({
      runId,
      startedAt,
      completedAt: now(),
      counters,
      errorCode: error?.code,
    })
    try {
      await saveFinalStatus({
        executionRepository,
        scope,
        status,
      })
    } catch {
      // A failed status write must not replace the original synchronization failure.
    }
    return status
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
  if (typeof executionRepository?.upsertExecution !== "function"
    || typeof executionRepository?.saveSyncStatus !== "function"
    || typeof executionRepository?.getSyncStatus !== "function") {
    throw new TypeError("Ledger synchronization requires an execution and status repository")
  }
  if (typeof orderRepository?.upsertHistorical !== "function"
    || typeof orderRepository?.findByExchangeOrderIdentity !== "function"
    || typeof orderRepository?.getOldestPendingOrderId !== "function") {
    throw new TypeError("Ledger synchronization requires an order-history repository")
  }
  if (typeof cursorRepository?.get !== "function"
    || typeof cursorRepository?.saveOrderCursor !== "function"
    || typeof cursorRepository?.saveTradeCursor !== "function") {
    throw new TypeError("Ledger synchronization requires a history cursor repository")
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
export function createLedgerSynchronization({
  executionRepository,
  orderRepository,
  cursorRepository,
  synchronizeAccountHistoryUseCase = synchronizeAccountHistory,
  now = Date.now,
  idFactory = randomUUID,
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

  async function synchronize(input = {}) {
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
    })
    activeRuns.set(key, {
      runId,
      promise,
    })
    try {
      return await promise
    } finally {
      if (activeRuns.get(key)?.promise === promise) {
        activeRuns.delete(key)
      }
    }
  }

  async function getStatus(input = {}) {
    const scope = resolveScope(input)
    return executionRepository.getSyncStatus({ scope })
  }

  return Object.freeze({
    synchronize,
    getStatus,
  })
} = {}) {
  if (typeof executionRepository?.upsertExecution !== "function"
    || typeof executionRepository?.saveSyncStatus !== "function"
    || typeof executionRepository?.getSyncStatus !== "function") {
    throw new TypeError("Ledger synchronization requires an execution and status repository")
  }
  if (typeof orderRepository?.upsertHistorical !== "function"
    || typeof orderRepository?.findByExchangeOrderIdentity !== "function"
    || typeof orderRepository?.getOldestPendingOrderId !== "function") {
    throw new TypeError("Ledger synchronization requires an order-history repository")
  }
  if (typeof cursorRepository?.get !== "function"
    || typeof cursorRepository?.saveOrderCursor !== "function"
    || typeof cursorRepository?.saveTradeCursor !== "function") {
    throw new TypeError("Ledger synchronization requires a history cursor repository")
  }
  if (typeof synchronizeAccountHistoryUseCase !== "function"
    || typeof now !== "function"
    || typeof idFactory !== "function") {
    throw new TypeError("Ledger synchronization requires valid use-case, clock and ID dependencies")
  }
  const activeRuns = new Map()

  async function synchronize(input = {}) {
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
    })
    activeRuns.set(key, {
      runId,
      promise,
    })
    try {
      return await promise
    } finally {
      if (activeRuns.get(key)?.promise === promise) {
        activeRuns.delete(key)
      }
    }
  }

  async function getStatus(input = {}) {
    const scope = resolveScope(input)
    return executionRepository.getSyncStatus({ scope })
  }

  return Object.freeze({
    synchronize,
    getStatus,
  })
}
