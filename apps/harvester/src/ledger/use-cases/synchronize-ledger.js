import { randomUUID } from "node:crypto"
import { defaultLogger } from "@coinzilla/utils"
import { synchronizeAccountHistory } from "../../use-cases/synchronize-account-history/index.js"
import { resolveBrokerHistoryCapabilities } from "../../use-cases/synchronize-account-history/helpers/resolve-broker-history-capabilities.js"
import { assertLedgerExecutionRepository } from "../application/ports/ledger-execution-repository.js"
import { assertLedgerOrderHistoryRepository } from "../application/ports/ledger-order-history-repository.js"
import { assertLedgerHistoryCursorRepository } from "../application/ports/ledger-history-cursor-repository.js"
import { createFillRepository } from "./create-ledger-fill-repository.js"
import {
  logSynchronizationEvent,
  logSynchronizationOutcome,
  logSynchronizationStart,
} from "./synchronization-logger.js"
import {
  createCompletedStatus,
  createFailedStatus,
  createRunningStatus,
  resolveDiagnostics,
  resolveFinalStatus,
  resolveSynchronizationResultErrorCode,
} from "./synchronization-status.js"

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

function validateRebuildOption({ forceRebuild } = {}) {
  if (forceRebuild !== undefined && typeof forceRebuild !== "boolean") {
    throw new TypeError("Ledger synchronization forceRebuild must be a boolean")
  }
}

function validateSynchronizationInput({ input } = {}) {
  validateBrokerHistoryReaders({
    broker: input?.broker,
  })
  validateRebuildOption({
    forceRebuild: input?.forceRebuild,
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
}

function resolveFinalStatusErrorCode({ result, missingRequiredStores } = {}) {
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
  const resolvedStatus = resolveFinalStatus({
    result,
    diagnostics,
  })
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
}

async function runAndPersistSynchronization({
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
