import { pathToFileURL } from "node:url"
import { createRuntimeShutdownHandler } from "./infrastructure/process/harvester-process-shutdown.js"
import { createHarvesterProcessIdentity } from "./infrastructure/process/create-harvester-process-identity.js"

const PROCESS_IDENTITY = createHarvesterProcessIdentity()
import { EventBus } from "@coinzilla/event-bus"
import { TelegramNotifier } from "@coinzilla/notifiers"
import { acquireHarvesterProcessLocks } from "./infrastructure/process-lock/acquire-harvester-process-locks.js"
import { createBinanceBrokerAdapter } from "./infrastructure/brokers/binance-broker-adapter.js"
import { PROVIDER_TYPES } from "./bootstrap/providers/provider-types.js"
import { startProviderAccounts } from "./bootstrap/providers/start-provider-accounts.js"
import { configureTelegramNotifications } from "./bootstrap/notifications/configure-process-telegram-notifications.js"
import { mapHarvesterProcessStartedData } from "./application/events/lifecycle-event-dtos.js"
import { defaultLogger } from "@coinzilla/utils"
import { startHarvester } from "./bootstrap/start-harvester.js"
import { loadAppConfig } from "./infrastructure/config/load-app-config.js"
import { applyHarvesterComponentEnvironmentOverrides } from "./bootstrap/config/apply-harvester-component-environment-overrides.js"
import { createHarvesterStrategyConfigValidators } from "././bootstrap/create-harvester-strategy-config-validators.js"
import { configureHarvesterLogging } from "./infrastructure/logging/configure-harvester-logging.js"
import { strategyLogMarkers } from "./bootstrap/strategy-metadata.js"
import { createLedgerConsoleRecordPresentation } from "./ledger/infrastructure/logging/create-ledger-console-presentation.js"
import { createLogCommandInterface } from "./infrastructure/logging/create-log-command-interface.js"
import { prepareOrderHistoryPersistence as prepareOrderHistoryPersistenceDefault } from "./persistence/infrastructure/prepare-order-history-persistence.js"
import {
  closeObservability,
  createDefaultJournalService,
  logTelegramNotificationSummary,
} from "./infrastructure/process/process-resource-cleanup.js"
import { setProcessLoggerContext } from "./infrastructure/process/process-startup-evidence.js"
import {
  acquireProcessStartupResources,
  ensureProcessJournalReady,
} from "./bootstrap/process-startup-resources.js"
import { publishRuntimeStarted } from "./bootstrap/process-runtime-status.js"
import { startOptionalTradingHistoryApi } from "./bootstrap/trading-history/start-optional-trading-history-api.js"
import { startHarvesterLocalApi } from "./bootstrap/start-harvester-local-api.js"
import { prepareLedgerPersistence as prepareLedgerPersistenceDefault } from "./ledger/infrastructure/prepare-ledger-persistence.js"
import { createLedgerStoreCoordinator } from "./ledger/infrastructure/ledger-store-coordinator.js"
import { createLedgerSynchronization } from "./ledger/use-cases/synchronize-ledger.js"
import { cleanupProcessStartupFailure } from "./infrastructure/process/process-startup-failure-cleanup.js"
import { synchronizeConfiguredMarketSpecifications } from "./bootstrap/synchronize-configured-market-specifications.js"



async function registerRuntimeShutdown({ runtime, options, resources } = {}) {
  if (typeof runtime.stop === "function") {
    const shutdown = createRuntimeShutdownHandler({
      runtime,
      eventPublisher: resources.eventPublisher,
      eventBus: resources.eventBus,
      telegramNotifications: resources.telegramNotifications,
      journalService: resources.journalService,
      processLock: resources.processLock,
      runtimeSessionId: options.processIdentity.runtimeSessionId,
      logger: options.logger,
      closeLogger: options.closeLogger,
      setIntervalFn: options.setIntervalFn,
      clearIntervalFn: options.clearIntervalFn,
      closeObservability: (cleanupOptions) => closeObservability({
        ...cleanupOptions,
        orderHistoryPersistence: resources.orderHistoryPersistence,
        ledgerPersistence: resources.ledgerPersistence,
        tradingHistoryApi: resources.tradingHistoryApi,
      }),
      logTelegramNotificationSummary,
    })
    options.registerSignalHandler("SIGINT", () => shutdown("SIGINT"))
    options.registerSignalHandler("SIGTERM", () => shutdown("SIGTERM"))
  } else {
    await options.closeLogger()
  }
}

async function startHarvesterRuntimeAndRegisterShutdown({ options, resources } = {}) {
  const runtime = await startProviderAccounts({
    providers: resources.providerInstances,
    start: (startOptions) => options.start({
      ...startOptions,
      orderHistoryPersistence: resources.orderHistoryPersistence,
      ledgerPersistence: resources.ledgerPersistence,
      requiredLedgerStores: resources.requiredLedgerStores,
      persistenceConfig: resources.persistenceConfig,
      createLedgerStoreCoordinator: options.createLedgerStoreCoordinator,
      createLedgerSynchronization: options.createLedgerSynchronization,
      processIdentity: options.processIdentity,
    }),
    appConfig: resources.appConfig,
    env: options.env,
    eventPublisher: resources.eventPublisher,
    runtimeSessionId: options.processIdentity.runtimeSessionId,
    operationalStateStore: resources.operationalStateStore,
    retainProviderLock: (providerInstanceId) =>
      resources.processLock.retainProvider(providerInstanceId),
    releaseProviderLock: (providerInstanceId) =>
      resources.processLock.releaseProvider(providerInstanceId),
  })
  publishRuntimeStarted({
    runtime,
    runtimeConfig: resources.runtimeConfig,
    eventPublisher: resources.eventPublisher,
    logger: options.logger,
  })
  if (typeof options.startTradingHistoryApi === "function") {
    await startOptionalTradingHistoryApi({
      options,
      resources,
      runtime,
    })
  }
  await registerRuntimeShutdown({
    runtime,
    options,
    resources,
  })
  return runtime
}


function resolveTradingHistoryApiStarter({ start, override } = {}) {
  if (override) {
    return override
  }
  if (start === startHarvester) {
    return startHarvesterLocalApi
  }
  // An injected runtime adapter is a test/embedding boundary, not a request to
  // bind the production HTTP listener as an unrelated process side effect.
  return null
}

function resolveOrderHistoryPersistencePreparer({
  start,
  override,
  logger,
}) {
  if (override) {
    return override
  }
  if (start === startHarvester) {
    return prepareOrderHistoryPersistenceDefault
  }
  try {
    logger?.warn?.({
      message: "Filled-order history is disabled for a custom start adapter unless an explicit persistence preparer is supplied.",
    })
  } catch {
    // Optional configuration diagnostics must not affect startup.
  }
  return async () => null
}

function resolveLedgerPersistencePreparer({ start, override } = {}) {
  if (override) {
    return override
  }
  if (start === startHarvester) {
    return prepareLedgerPersistenceDefault
  }
  return async () => null
}

function resolveLedgerStoreCoordinatorFactory({ start } = {}) {
  if (start !== startHarvester) {
    return undefined
  }
  return createLedgerStoreCoordinator
}

function resolveLedgerSynchronizationFactory({ start } = {}) {
  if (start !== startHarvester) {
    return undefined
  }
  return createLedgerSynchronization
}

function createProviderAdapterFactories({ options } = {}) {
  return {
    [PROVIDER_TYPES.BINANCE]: createBinanceBrokerAdapter,
    ...(options.providerAdapterFactories ?? {}),
  }
}

function createDefaultLoadConfig({ options, env, logger }) {
  return (source) => loadAppConfig({
    source,
    env,
    transformConfig: (config) => applyHarvesterComponentEnvironmentOverrides({
      config,
      env,
    }),
    strategyConfigValidators: createHarvesterStrategyConfigValidators(),
    synchronizeMarketSpecifications: ({ appConfig, missingSymbols, specificationPath }) =>
      synchronizeConfiguredMarketSpecifications({
        appConfig,
        env,
        adapterFactories: createProviderAdapterFactories({ options }),
        missingSymbols,
        specificationPath,
        logger,
      }),
  })
}
function createPersistenceDependencies(options) {
  const { start, prepareOverride, prepareLedgerOverride, startApiOverride, logger } = options
  return {
    prepareOrderHistoryPersistence: resolveOrderHistoryPersistencePreparer({
      start,
      override: prepareOverride,
      logger,
    }),
    prepareLedgerPersistence: resolveLedgerPersistencePreparer({
      start,
      override: prepareLedgerOverride,
    }),
    createLedgerStoreCoordinator: resolveLedgerStoreCoordinatorFactory({ start }),
    createLedgerSynchronization: resolveLedgerSynchronizationFactory({ start }),
    startTradingHistoryApi: resolveTradingHistoryApiStarter({
      start,
      override: startApiOverride,
    }),
  }
}
function createMainDependencies({ options }) {
  const {
    logger = defaultLogger,
    env = process.env,
    start = startHarvester,
    createEventBus = ({ logger: eventBusLogger } = {}) => new EventBus({ logger: eventBusLogger }),
    createJournalService = createDefaultJournalService,
    acquireProcessLock = acquireHarvesterProcessLocks,
    loadConfig = createDefaultLoadConfig({
      options,
      env,
      logger,
    }),
    configSource,
    registerSignalHandler = (...args) => process.on(...args),
    closeLogger = async () => {},
    setIntervalFn,
    clearIntervalFn,
    createTelegramNotifier = (notifierOptions) => new TelegramNotifier(notifierOptions),
    createOperationalStateStore,
    prepareOrderHistoryPersistence: prepareOverride,
    prepareLedgerPersistence: prepareLedgerOverride,
    startTradingHistoryApi: startApiOverride,
    processIdentity = PROCESS_IDENTITY,
  } = options
  return {
    start,
    logger,
    createEventBus,
    createJournalService,
    acquireProcessLock,
    loadConfig,
    configSource,
    env,
    registerSignalHandler,
    closeLogger,
    setIntervalFn,
    clearIntervalFn,
    createTelegramNotifier,
    createOperationalStateStore,
    ...createPersistenceDependencies({
      start,
      prepareOverride,
      prepareLedgerOverride,
      startApiOverride,
      logger,
    }),
    providerAdapterFactories: createProviderAdapterFactories({ options }),
    processIdentity,
  }
}
function createInitialProcessResources() {
  return {
    processStartedPublication: Promise.resolve({
      ok: true,
      skipped: true,
    }),
    runtimeStartAttempted: false,
    orderHistoryPersistence: null,
    ledgerPersistence: null,
    requiredLedgerStores: [],
    persistenceComposition: null,
    persistenceConfig: null,
    tradingHistoryApi: null,
  }
}

async function runMainStartup({ dependencies, resources, processStartedDataResult }) {
  try {
    await acquireProcessStartupResources({
      options: dependencies,
      resources,
      processStartedDataResult,
    })
    await configureTelegramNotifications({
      options: dependencies,
      resources,
    })
    await ensureProcessJournalReady({
      journalService: resources.journalService,
    })
    await resources.processStartedPublication
    resources.runtimeStartAttempted = true
    const runtime = await startHarvesterRuntimeAndRegisterShutdown({
      options: dependencies,
      resources,
    })
    return {
      runtime,
      journalService: resources.journalService,
    }
  } catch (error) {
    await cleanupProcessStartupFailure({
      error,
      options: dependencies,
      resources,
    })
    return undefined
  }
}

export async function main(options = {}) {
  const dependencies = createMainDependencies({ options })
  const processStartedDataResult = mapHarvesterProcessStartedData(dependencies.processIdentity)
  setProcessLoggerContext({
    logger: dependencies.logger,
    processStartedDataResult,
  })
  const resources = createInitialProcessResources()
  return runMainStartup({
    dependencies,
    resources,
    processStartedDataResult,
  })
}
export async function runDirectExecution({
  processIdentity = PROCESS_IDENTITY,
  logger = defaultLogger,
  configureLogging = configureHarvesterLogging,
  createCommandInterface = createLogCommandInterface,
  runMain = main,
} = {}) {
  const processStartedContext = mapHarvesterProcessStartedData(processIdentity)
  const logging = await configureLogging({
    logger,
    processIdentity,
    createConsoleRecordPresentation: createLedgerConsoleRecordPresentation,
    strategyLogMarkers,
  })
  if (processStartedContext.ok) {
    logger.setContext(processStartedContext.data)
  }
  let commandInterface
  try {
    commandInterface = createCommandInterface({ logger })
  } catch (error) {
    await logging.close()
    throw error
  }

  await runMain({
    processIdentity,
    errorBuffer: logging.errorBuffer,
    closeLogger: async () => {
      commandInterface.close()
      await logging.close()
    },
  })
}

const isDirectExecution = process.argv[1]
  && pathToFileURL(process.argv[1]).href === import.meta.url

if (isDirectExecution) {
  await runDirectExecution()
}
