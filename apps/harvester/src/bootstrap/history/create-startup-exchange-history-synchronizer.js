import { createLedgerStoreCoordinator as createLedgerStoreCoordinatorDefault } from "../../ledger/infrastructure/ledger-store-coordinator.js"
import { resolveRequiredLedgerStores } from "../../ledger/infrastructure/resolve-required-ledger-stores.js"
import { createLedgerSynchronization as createLedgerSynchronizationDefault } from "../../ledger/use-cases/synchronize-ledger.js"

function shouldSynchronizeStartupHistory({ symbols } = {}) {
  return Array.isArray(symbols) && symbols.length > 0
}

function logHistorySyncSkipped({ startup, identity, reason, missingRequiredStores = [] } = {}) {
  startup.logger.warn?.({
    message: "Broker history synchronization skipped because no required compact Ledger store is available",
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

function createHistoryFailureError({ error } = {}) {
  return {
    errorName: error?.name ?? "Error",
    errorCode: error?.code ?? "HARVESTER_ACCOUNT_HISTORY_SYNC_FAILED",
    errorMessage: error?.message ?? "Account history synchronization failed",
  }
}

function logHistorySyncFailure({ startup, identity, result } = {}) {
  const error = result?.errors?.[0]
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
    historyDiagnostics: error?.historyDiagnostics,
    errors: result?.errors,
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
    : `Account history synchronization completed with unavailable required Ledger stores: ${unavailableStores.join(", ")}`
  const error = new Error(message)
  error.name = "AccountHistorySynchronizationError"
  error.code = status.errorCode ?? "HARVESTER_ACCOUNT_HISTORY_SYNC_FAILED"
  error.historyDiagnostics = diagnostics
  return error
}

function createUnexpectedStartupHistoryError({ error, symbols } = {}) {
  const wrapped = new Error(`Account history synchronization could not complete for ${symbols.length} configured markets: ${error?.message ?? String(error)}`)
  wrapped.name = "AccountHistorySynchronizationError"
  wrapped.code = error?.code ?? "HARVESTER_ACCOUNT_HISTORY_SYNC_FAILED"
  wrapped.cause = error
  wrapped.historyDiagnostics = error?.historyDiagnostics ?? {
    marketsAttempted: symbols,
    marketsQueried: [],
    marketsFailed: symbols,
    currentMarket: null,
    failures: [{
      market: symbols[0],
      failureStage: "STARTUP_HISTORY_SYNCHRONIZATION",
      errorName: error?.name ?? "Error",
      errorCode: error?.code,
      errorMessage: error?.message ?? String(error),
    }],
  }
  return wrapped
}

export function createStartupExchangeHistorySynchronizer({
  createLedgerStoreCoordinator = createLedgerStoreCoordinatorDefault,
  createLedgerSynchronization = createLedgerSynchronizationDefault,
} = {}) {
  return async function synchronizeStartupExchangeHistory({ startup, portfolio, resources } = {}) {
    const identity = startup.providerIdentity ?? portfolio.accountRuntime.identity
    const symbols = startup.executionSymbols
    if (!shouldSynchronizeStartupHistory({ symbols })) {
      return
    }
    const requiredStores = startup.requiredLedgerStores ?? resolveRequiredLedgerStores({
      appConfig: startup.appConfig,
      persistenceConfig: startup.persistenceConfig,
    })
    if (requiredStores.length === 0) {
      logHistorySyncSkipped({
        startup,
        identity,
        reason: "No compact Ledger store is enabled",
      })
      return
    }
    const storeCoordinator = createLedgerStoreCoordinator({
      ledgerPersistence: startup.ledgerPersistence,
      orderHistoryPersistence: startup.orderHistoryPersistence,
      requiredStores,
      logger: startup.logger,
    })
    if (!storeCoordinator.available) {
      logHistorySyncSkipped({
        startup,
        identity,
        reason: "Required compact Ledger persistence is unavailable",
        missingRequiredStores: storeCoordinator.missingRequiredStores,
      })
      return
    }
    const synchronization = createLedgerSynchronization({
      executionRepository: storeCoordinator.executionRepository,
      orderRepository: storeCoordinator.orderRepository,
      cursorRepository: storeCoordinator.cursorRepository,
      positionRepositories: storeCoordinator.positionRepositories,
      missingRequiredStores: storeCoordinator.missingRequiredStores,
      logger: startup.logger,
      now: startup.now,
    })
    let status
    try {
      status = await synchronization.synchronize({
        broker: resources.broker,
        getMarketMetadata: portfolio.getMarketMetadata,
        symbols,
        providerIdentity: identity,
        environment: startup.tradingMode,
        now: startup.now,
      })
    } catch (error) {
      logHistorySyncFailure({
        startup,
        identity,
        result: {
          errors: [createUnexpectedStartupHistoryError({
            error,
            symbols,
          })],
        },
      })
      return
    }
    if (status.status === "completed") {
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
      result: {
        errors: [createStartupHistorySynchronizationError({
          status,
          symbols,
        })],
      },
    })
  }
}
