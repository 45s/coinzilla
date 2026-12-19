import { describeProcessError } from "../../infrastructure/logging/describe-process-error.js"
import { prepareLedgerPersistence as prepareLedgerPersistenceDefault } from "../../ledger/infrastructure/prepare-ledger-persistence.js"
import {
  createExchangeAccountReaders as createExchangeAccountReadersDefault,
  createExchangeAccountUpdateSubscription as createExchangeAccountUpdateSubscriptionDefault,
} from "../providers/create-exchange-account-readers.js"

function shouldStartTradingHistoryApi({ runtime, appConfig, logger } = {}) {
  if (appConfig?.components?.tradingHistoryApi?.enabled === false) {
    logOptionalTradingHistoryApi({
      logger,
      level: "info",
      details: {
        message: "Harvester local API disabled by app configuration.",
      },
    })
    return false
  }
  return typeof runtime?.stop === "function"
}

function describeLedgerPersistenceFailure({ ledgerPersistence } = {}) {
  return ledgerPersistence.cause
    ? describeProcessError(ledgerPersistence.cause)
    : undefined
}

function logOptionalTradingHistoryApi({ logger, level, details } = {}) {
  try {
    logger?.[level]?.(details)
  } catch {
    // Optional API diagnostics must never block trading startup or shutdown.
  }
}

function createTradingHistoryApiStartInput({
  options,
  resources,
  database,
  environment,
  operator,
  exchangeAccounts,
  subscribeExchangeAccountUpdates,
  ledgerPersistence,
  orderHistoryPersistence,
  runtime,
  requiredStores,
} = {}) {
  return {
    database,
    orderHistoryPersistence,
    requiredStores,
    environment,
    env: options.env,
    logger: options.logger,
    eventBus: resources.eventBus,
    ...(operator === undefined ? {} : { operator }),
    exchangeAccounts,
    subscribeExchangeAccountUpdates,
    ledgerPersistence,
    runtime,
  }
}

async function startTradingHistoryApiService({
  options,
  resources,
  database,
  environment,
  operator,
  exchangeAccounts,
  subscribeExchangeAccountUpdates,
  ledgerPersistence,
  orderHistoryPersistence,
  runtime,
  requiredStores,
} = {}) {
  try {
    const service = await options.startTradingHistoryApi(
      createTradingHistoryApiStartInput({
        options,
        resources,
        database,
        environment,
        operator,
        exchangeAccounts,
        subscribeExchangeAccountUpdates,
        ledgerPersistence,
        orderHistoryPersistence,
        runtime,
        requiredStores,
      }),
    )
    resources.tradingHistoryApi = service
    if (service?.address) {
      logOptionalTradingHistoryApi({
        logger: options.logger,
        level: "info",
        details: {
          message: "Harvester local API started.",
          environment,
          host: service.address.address,
          port: service.address.port,
        },
      })
    }
  } catch (error) {
    await ledgerPersistence?.close?.()
    logOptionalTradingHistoryApi({
      logger: options.logger,
      level: "error",
      details: {
        message: "Harvester local API startup failed; trading will continue without the optional API.",
        errorName: error?.name ?? "Error",
        errorCode: error?.code ?? "HARVESTER_TRADING_HISTORY_API_STARTUP_FAILED",
      },
    })
  }
}

function resolveRequiredLedgerStores({ resources } = {}) {
  const components = resources.appConfig?.components ?? {}
  const persistenceConfig = resources.persistenceConfig ?? {}
  const requiredStores = []
  if (components.ledger?.enabled === true && persistenceConfig.ledger?.enabled !== false) {
    requiredStores.push("mongodb")
  }
  if (components.localTradingHistory?.enabled === true && persistenceConfig.tradingHistory?.enabled !== false) {
    requiredStores.push("sqlite")
  }
  return requiredStores
}

function logMissingRelationalHistory({ database, options, environment } = {}) {
  if (database) {
    return
  }
  logOptionalTradingHistoryApi({
    logger: options.logger,
    level: "warn",
    details: {
      message: "Relational trading-history persistence is unavailable; the local runtime API will start with persisted-history routes returning HTTP 503.",
      environment: environment ?? "unknown",
    },
  })
}

async function initializeConfiguredLedgerPersistence({ options, resources, prepareLedgerPersistence, environment } = {}) {
  const initialize = () => prepareLedgerPersistence({
    env: options.env,
    tradingMode: environment,
    persistenceConfig: resources.persistenceConfig,
    persistenceComposition: resources.persistenceComposition,
    logger: options.logger,
  })
  if (resources.persistenceComposition) {
    return resources.persistenceComposition.initializeOnce("ledger", initialize)
  }
  return initialize()
}

function logUnavailableLedgerPersistence({ options, ledgerPersistence, environment } = {}) {
  if (ledgerPersistence.available) {
    return
  }
  logOptionalTradingHistoryApi({
    logger: options.logger,
    level: "warn",
    details: {
      message: "Ledger persistence is unavailable; Dashboard Ledger routes will return HTTP 503.",
      code: ledgerPersistence.code,
      failure: describeLedgerPersistenceFailure({ ledgerPersistence }),
      environment: environment ?? "unknown",
    },
  })
}

async function prepareTradingHistoryApiPersistence({
  options,
  resources,
  prepareLedgerPersistence,
} = {}) {
  const database = resources.orderHistoryPersistence?.relationalDatabase
  const environment = resources.runtimeConfig?.tradingMode ?? options.env.TRADING_MODE
  logMissingRelationalHistory({
    database,
    options,
    environment,
  })
  const ledgerPersistence = await initializeConfiguredLedgerPersistence({
    options,
    resources,
    prepareLedgerPersistence,
    environment,
  })
  logUnavailableLedgerPersistence({
    options,
    ledgerPersistence,
    environment,
  })
  return {
    database,
    orderHistoryPersistence: resources.orderHistoryPersistence,
    environment,
    ledgerPersistence,
    requiredStores: resolveRequiredLedgerStores({ resources }),
  }
}

export async function startOptionalTradingHistoryApi({
  options,
  resources,
  runtime,
  prepareLedgerPersistence = prepareLedgerPersistenceDefault,
  createExchangeAccountReaders = createExchangeAccountReadersDefault,
  createExchangeAccountUpdateSubscription = createExchangeAccountUpdateSubscriptionDefault,
} = {}) {
  if (!shouldStartTradingHistoryApi({
    runtime,
    appConfig: resources.appConfig,
    logger: options.logger,
  })) {
    return
  }
  const persistence = await prepareTradingHistoryApiPersistence({
    options,
    resources,
    prepareLedgerPersistence,
  })
  await startTradingHistoryApiService({
    options,
    resources,
    ...persistence,
    runtime,
    operator: runtime.getOperator?.() ?? runtime.accountRuntimes?.[0]?.getOperator?.(),
    exchangeAccounts: createExchangeAccountReaders({ runtime }),
    subscribeExchangeAccountUpdates: createExchangeAccountUpdateSubscription({ runtime }),
  })
  logOptionalTradingHistoryApi({
    logger: options.logger,
    level: "info",
    details: {
      message: "Harvester persistence profile status.",
      persistence: resources.persistenceComposition?.getHealthSnapshot?.(),
    },
  })
}
