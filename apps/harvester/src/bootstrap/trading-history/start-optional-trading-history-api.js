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
      message: "Legacy relational order/fill history is unavailable; compact Ledger stores are health-checked independently.",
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

function isAvailableSqliteStore({ orderHistoryPersistence } = {}) {
  const database = orderHistoryPersistence?.database
  return database?.state !== "closed" && typeof database?.create === "function"
}

function resolveAvailableLedgerStores({
  requiredStores,
  ledgerPersistence,
  orderHistoryPersistence,
} = {}) {
  const availableStores = []
  if (requiredStores.includes("mongodb") && ledgerPersistence?.available === true) {
    availableStores.push("mongodb")
  }
  if (requiredStores.includes("sqlite") && isAvailableSqliteStore({ orderHistoryPersistence })) {
    availableStores.push("sqlite")
  }
  return availableStores
}

function resolveMissingRequiredStores({ requiredStores, availableStores } = {}) {
  return requiredStores.filter((store) => !availableStores.includes(store))
}

function createLedgerAvailabilityDetails({
  ledgerPersistence,
  missingRequiredStores,
  availableStores,
  environment,
} = {}) {
  const message = availableStores.length > 0
    ? "One or more required Ledger stores are unavailable; healthy stores remain active and synchronization will report partial completion."
    : "No enabled Ledger store is available; Dashboard Ledger routes will return HTTP 503."
  const failure = ledgerPersistence?.available === false
    ? describeLedgerPersistenceFailure({ ledgerPersistence })
    : null
  return {
    message,
    code: ledgerPersistence?.code ?? "LEDGER_REQUIRED_STORE_UNAVAILABLE",
    missingRequiredStores,
    availableStores,
    failure,
    environment: environment ?? "unknown",
  }
}

function logUnavailableLedgerPersistence({
  options,
  ledgerPersistence,
  orderHistoryPersistence,
  requiredStores,
  environment,
} = {}) {
  const availableStores = resolveAvailableLedgerStores({
    requiredStores,
    ledgerPersistence,
    orderHistoryPersistence,
  })
  const missingRequiredStores = resolveMissingRequiredStores({
    requiredStores,
    availableStores,
  })
  if (missingRequiredStores.length === 0) {
    return
  }
  logOptionalTradingHistoryApi({
    logger: options.logger,
    level: "warn",
    details: createLedgerAvailabilityDetails({
      ledgerPersistence,
      missingRequiredStores,
      availableStores,
      environment,
    }),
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
  const requiredStores = resolveRequiredLedgerStores({ resources })
  const ledgerPersistence = requiredStores.includes("mongodb")
    ? await initializeConfiguredLedgerPersistence({ options,
resources,
prepareLedgerPersistence,
environment })
    : null
  logUnavailableLedgerPersistence({
    options,
    ledgerPersistence,
    orderHistoryPersistence: resources.orderHistoryPersistence,
    requiredStores,
    environment,
  })
  return {
    database,
    orderHistoryPersistence: resources.orderHistoryPersistence,
    environment,
    ledgerPersistence,
    requiredStores,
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
