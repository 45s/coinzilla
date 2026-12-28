import { resolveBrokerHistoryCapabilities } from "../../use-cases/synchronize-account-history/helpers/resolve-broker-history-capabilities.js"
import { AccountHistorySynchronizationError } from "../../use-cases/synchronize-account-history/account-history-synchronization-error.js"
import { assertLedgerHistoryCursorRepository } from "../../ledger/application/ports/ledger-history-cursor-repository.js"

function shouldSynchronizeStartupHistory({ symbols } = {}) {
  return Array.isArray(symbols) && symbols.length > 0
}

function logHistorySyncSkipped({ startup, identity, reason, missingRequiredStores = [] } = {}) {
  startup.logger.warn?.({
    message: "Broker history synchronization skipped because required capabilities or compact Ledger stores are unavailable",
    providerInstanceId: identity?.providerInstanceId,
    environment: startup.tradingMode,
    reason,
    missingRequiredStores,
  })
}

function createHistoryFailureIdentity({ error } = {}) {
  const diagnostics = error?.historyDiagnostics
  const failure = diagnostics?.failures?.[0]
  return {
    symbol: failure?.market ?? diagnostics?.currentMarket,
    brokerOrderId: failure?.brokerOrderId,
    clientOrderId: failure?.clientOrderId,
    executionId: failure?.tradeId,
    failureCategory: "HISTORY_SYNC",
    failureStage: failure?.failureStage,
  }
}

function resolveHistorySynchronizationErrorCode(code) {
  return typeof code === "string" && code.trim().length > 0
    ? code
    : "HARVESTER_ACCOUNT_HISTORY_SYNC_FAILED"
}

function createHistoryFailureError({ error } = {}) {
  const errorMessage = error?.name === "AccountHistorySynchronizationError" &&
    typeof error.message === "string" &&
    error.message.length <= 200
    ? error.message
    : undefined
  return {
    errorName: error?.name ?? "Error",
    errorCode: error?.code ?? "HARVESTER_ACCOUNT_HISTORY_SYNC_FAILED",
    errorMessage: errorMessage ?? "Account history synchronization failed",
  }
}

function createSafeHistoryDiagnostics({ diagnostics } = {}) {
  if (!diagnostics || typeof diagnostics !== "object") {
    return diagnostics
  }
  const failures = Array.isArray(diagnostics.failures)
    ? diagnostics.failures.map((failure) => ({
      ...failure,
      ...(failure.errorMessage !== undefined
        ? { errorMessage: "Broker history synchronization failed; inspect structured error metadata." }
        : {}),
    }))
    : undefined
  return Object.freeze({
    ...diagnostics,
    ...(failures ? { failures: Object.freeze(failures) } : {}),
  })
}

function logHistorySyncFailure({ startup, identity, error } = {}) {
  startup.logger.error?.({
    message: "Broker history synchronization failed; compact Ledger coverage is incomplete",
    providerType: identity.providerType,
    providerInstanceId: identity.providerInstanceId,
    accountId: identity.accountId,
    environment: startup.tradingMode,
    ...createHistoryFailureIdentity({ error }),
    ...createHistoryFailureError({ error }),
    component: "synchronize-account-history",
    operation: "synchronizeStartupExchangeHistory",
    historyDiagnostics: createSafeHistoryDiagnostics({ diagnostics: error?.historyDiagnostics }),
  })
}

function logHistorySyncSuccess({ startup, identity, status } = {}) {
  startup.logger.info?.({
    message: "Broker history synchronized into compact Ledger positions and pending orders; global coverage remains unverified",
    providerType: identity.providerType,
    providerInstanceId: identity.providerInstanceId,
    accountId: identity.accountId,
    environment: startup.tradingMode,
    ...status,
  })
}

function createStartupHistorySynchronizationError({ status, symbols } = {}) {
  const diagnostics = status.historyDiagnostics ?? status
  const failedMarkets = diagnostics.marketsFailed ?? status.marketsFailed ?? []
  const attemptedMarkets = diagnostics.marketsAttempted ?? status.marketsAttempted ?? symbols
  const unavailableStores = status.missingRequiredStores ?? []
  const message = failedMarkets.length > 0
    ? `Account history synchronization failed for ${failedMarkets.length} of ${attemptedMarkets.length} configured markets`
    : `Account history synchronization is unavailable for required stores: ${unavailableStores.join(", ")}`
  return new AccountHistorySynchronizationError({
    message,
    code: resolveHistorySynchronizationErrorCode(status.errorCode),
    context: {
      attemptedMarketCount: attemptedMarkets.length,
      failedMarketCount: failedMarkets.length,
      missingRequiredStores: unavailableStores.join(","),
    },
    historyDiagnostics: diagnostics,
  })
}

function createUnexpectedStartupHistoryError({ error, symbols } = {}) {
  const historyDiagnostics = error?.historyDiagnostics ?? {
    marketsAttempted: symbols,
    marketsQueried: [],
    marketsFailed: symbols,
    currentMarket: null,
    failures: [{
      market: symbols[0] ?? null,
      failureStage: "STARTUP_HISTORY_SYNCHRONIZATION",
      errorName: error?.name ?? "Error",
      errorCode: error?.code ?? null,
    }],
  }
  return new AccountHistorySynchronizationError({
    message: `Account history synchronization could not complete for ${symbols.length} configured markets`,
    code: resolveHistorySynchronizationErrorCode(error?.code),
    cause: error,
    context: {
      attemptedMarketCount: symbols.length,
      failedMarketCount: symbols.length,
      missingRequiredStores: "",
    },
    historyDiagnostics,
  })
}

function resolveStartupHistoryDependencies({
  startup,
  createLedgerStoreCoordinator,
  createLedgerSynchronization,
} = {}) {
  const requiredStores = startup.requiredLedgerStores
  const coordinatorFactory = createLedgerStoreCoordinator ?? startup.createLedgerStoreCoordinator
  const synchronizationFactory = createLedgerSynchronization ?? startup.createLedgerSynchronization
  if (!Array.isArray(requiredStores) || requiredStores.length === 0) {
    return null
  }
  if (typeof coordinatorFactory !== "function" || typeof synchronizationFactory !== "function") {
    return { reason: "Ledger persistence adapters are unavailable in this runtime" }
  }
  return {
    requiredStores,
    coordinatorFactory,
    synchronizationFactory,
  }
}

async function createStartupHistorySynchronization({ startup, identity, dependencies } = {}) {
  const storeCoordinator = await dependencies.coordinatorFactory({
    ledgerPersistence: startup.ledgerPersistence,
    orderHistoryPersistence: startup.orderHistoryPersistence,
    requiredStores: dependencies.requiredStores,
    logger: startup.logger,
  })
  if (!storeCoordinator.available) {
    logHistorySyncSkipped({
      startup,
      identity,
      reason: "Required compact Ledger persistence is unavailable",
      missingRequiredStores: storeCoordinator.missingRequiredStores,
    })
    return null
  }
  try {
    assertLedgerHistoryCursorRepository({ repository: storeCoordinator.cursorRepository })
  } catch (error) {
    logHistorySyncSkipped({
      startup,
      identity,
      reason: error.message,
    })
    return null
  }
  return dependencies.synchronizationFactory({
    executionRepository: storeCoordinator.executionRepository,
    orderRepository: storeCoordinator.orderRepository,
    cursorRepository: storeCoordinator.cursorRepository,
    positionRepositories: storeCoordinator.positionRepositories,
    missingRequiredStores: storeCoordinator.missingRequiredStores,
    logger: startup.logger,
    now: startup.now,
  })
}

async function executeStartupHistorySynchronization({
  synchronization,
  startup,
  portfolio,
  resources,
  identity,
  symbols,
  skipOpenOrdersSnapshot,
} = {}) {
  return synchronization.synchronize({
    broker: resources.broker,
    getMarketMetadata: portfolio.getMarketMetadata,
    symbols,
    providerIdentity: identity,
    environment: startup.tradingMode,
    now: startup.now,
    skipOpenOrdersSnapshot,
  })
}

function logStartupHistoryOutcome({ startup, identity, status, symbols } = {}) {
  if (status.status === "already_running") {
    startup.logger.info?.({
      message: "Startup broker history synchronization reused an already-running account sync",
      providerType: identity.providerType,
      providerInstanceId: identity.providerInstanceId,
      accountId: identity.accountId,
      environment: startup.tradingMode,
      runId: status.runId,
    })
    return
  }
  if (status.status === "completed") {
    if (status.openOrdersSnapshotAvailable === false) {
      startup.logger.warn?.({
        message: "Broker history synchronized without a current open-order snapshot; pending-order coverage may be incomplete",
        providerType: identity.providerType,
        providerInstanceId: identity.providerInstanceId,
        accountId: identity.accountId,
        environment: startup.tradingMode,
      })
    }
    logHistorySyncSuccess({
      startup,
      identity,
      status,
    })
    return
  }
  logHistorySyncFailure({
    startup,
    identity,
    error: createStartupHistorySynchronizationError({
      status,
      symbols,
    }),
  })
}

async function synchronizeStartupHistory({
  startup,
  portfolio,
  resources,
  identity,
  symbols,
  dependencies,
  skipOpenOrdersSnapshot = false,
} = {}) {
  const synchronization = await createStartupHistorySynchronization({
    startup,
    identity,
    dependencies,
  })
  if (!synchronization) {
    return
  }
  let status
  try {
    status = await executeStartupHistorySynchronization({
      synchronization,
      startup,
      portfolio,
      resources,
      identity,
      symbols,
      skipOpenOrdersSnapshot,
    })
  } catch (error) {
    logHistorySyncFailure({
      startup,
      identity,
      error: createUnexpectedStartupHistoryError({
        error,
        symbols,
      }),
    })
    return
  }
  logStartupHistoryOutcome({
    startup,
    identity,
    status,
    symbols,
  })
}

function resolveConfiguredHistorySymbols({ appConfig } = {}) {
  const directSymbols = Array.isArray(appConfig?.marketSymbols)
    ? appConfig.marketSymbols
    : []
  const strategySymbols = Object.values(appConfig?.strategies ?? {})
    .flatMap((strategy) => Object.keys(strategy?.pairs ?? {}))
  return [...new Set([...directSymbols, ...strategySymbols])]
}

function resolveStartupHistorySymbols({ startup } = {}) {
  const symbolScopes = [
    startup?.executionSymbols,
    startup?.marketSymbols,
    resolveConfiguredHistorySymbols({ appConfig: startup?.appConfig }),
    startup?.enabledSymbols,
  ]
  return [...new Set(symbolScopes.flatMap((symbols) =>
    Array.isArray(symbols)
      ? symbols.filter((symbol) => typeof symbol === "string" && symbol.trim().length > 0)
      : [],
  ))]
}

export function createStartupExchangeHistorySynchronizer({
  createLedgerStoreCoordinator,
  createLedgerSynchronization,
} = {}) {
  return async function synchronizeStartupExchangeHistory({ startup, portfolio, resources } = {}) {
    const identity = startup.providerIdentity ?? portfolio.accountRuntime.identity
    const symbols = resolveStartupHistorySymbols({ startup })
    if (!shouldSynchronizeStartupHistory({ symbols })) {
      return
    }
    const dependencies = resolveStartupHistoryDependencies({
      startup,
      createLedgerStoreCoordinator,
      createLedgerSynchronization,
    })
    if (dependencies === null) {
      return
    }
    if (dependencies.reason) {
      logHistorySyncSkipped({
        startup,
        identity,
        reason: dependencies.reason,
      })
      return
    }
    const capabilities = resolveBrokerHistoryCapabilities({
      broker: resources.broker,
    })
    if (capabilities.missingRequired.length > 0) {
      logHistorySyncSkipped({
        startup,
        identity,
        reason: `Broker does not declare required canonical history capabilities: ${capabilities.missingRequired.join(", ")}`,
      })
      return
    }
    await synchronizeStartupHistory({
      startup,
      portfolio,
      resources,
      identity,
      symbols,
      dependencies,
      skipOpenOrdersSnapshot: capabilities.skipOpenOrdersSnapshot,
    })
  }
}
