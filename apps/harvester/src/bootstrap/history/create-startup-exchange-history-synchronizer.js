function shouldSynchronizeStartupHistory({ identity, symbols } = {}) {
  return identity?.providerType === "binance" &&
    Array.isArray(symbols) &&
    symbols.length > 0
}

function hasOrderHistoryRepository({ persistence } = {}) {
  const repository = persistence?.orderRepository
  return typeof repository?.upsertHistorical === "function" &&
    typeof repository?.findByExchangeOrderIdentity === "function" &&
    typeof repository?.getOldestPendingOrderId === "function"
}

function hasFillHistoryRepository({ persistence } = {}) {
  return typeof persistence?.fillRepository?.upsert === "function"
}

function hasHistoryCursorRepository({ persistence } = {}) {
  const repository = persistence?.historySyncCursorRepository
  return typeof repository?.get === "function" &&
    typeof repository?.saveOrderCursor === "function" &&
    typeof repository?.saveTradeCursor === "function"
}

function hasHistoryPersistence({ persistence } = {}) {
  return hasOrderHistoryRepository({ persistence }) &&
    hasFillHistoryRepository({ persistence }) &&
    hasHistoryCursorRepository({ persistence })
}

function logHistorySyncSkipped({ startup, identity } = {}) {
  startup.logger.warn?.({
    message: "Exchange history synchronization skipped because relational history persistence is unavailable",
    providerInstanceId: identity?.providerInstanceId,
    environment: startup.tradingMode,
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
    errorCode: error?.code ?? "HARVESTER_HISTORY_SYNC_FAILED",
    errorMessage: error?.message ?? "Exchange history synchronization failed",
  }
}

function logHistorySyncFailure({ startup, identity, result } = {}) {
  const error = result?.errors?.[0]
  startup.logger.error?.({
    message: "Exchange history synchronization failed; historical coverage is incomplete",
    providerType: identity.providerType,
    providerInstanceId: identity.providerInstanceId,
    accountId: identity.accountId,
    environment: startup.tradingMode,
    ...createHistoryFailureIdentity({
      error,
    }),
    ...createHistoryFailureError({
      error,
    }),
    component: "synchronize-account-history",
    operation: "synchronizeStartupExchangeHistory",
    historyDiagnostics: error?.historyDiagnostics,
    errors: result?.errors,
  })
}

function logHistorySyncSuccess({ startup, identity, result } = {}) {
  startup.logger.info?.({
    message: "Exchange history pages scanned for configured markets; global coverage remains unverified",
    providerInstanceId: identity.providerInstanceId,
    environment: startup.tradingMode,
    ...result.data,
  })
}

export function createStartupExchangeHistorySynchronizer({ synchronizeAccountHistory }) {
  return async function synchronizeStartupExchangeHistory({ startup, portfolio, resources } = {}) {
    if (startup.appConfig.strategies?.CG_coinGrabber?.settings?.processRecovery?.enabled !== true) {
      startup.logger.info?.({
        message: "Startup exchange history synchronization skipped because CG process-restart recovery is disabled",
        component: "synchronize-account-history",
        reason: "CG_PROCESS_RECOVERY_STRATEGY_DISABLED",
      })
      return
    }
    const identity = startup.providerIdentity ?? portfolio.accountRuntime.identity
    const persistence = startup.orderHistoryPersistence
    if (!shouldSynchronizeStartupHistory({
      identity,
      symbols: startup.executionSymbols,
    })) {
      return
    }
    if (!hasHistoryPersistence({
      persistence,
    })) {
      logHistorySyncSkipped({
        startup,
        identity,
      })
      return
    }
    const result = await synchronizeAccountHistory({
      broker: resources.broker,
      symbols: startup.executionSymbols,
      providerIdentity: identity,
      environment: startup.tradingMode,
      orderRepository: persistence.orderRepository,
      fillRepository: persistence.fillRepository,
      cursorRepository: persistence.historySyncCursorRepository,
    })
    if (result?.ok !== true) {
      logHistorySyncFailure({
        startup,
        identity,
        result,
      })
      return
    }
    logHistorySyncSuccess({
      startup,
      identity,
      result,
    })
  }
}
