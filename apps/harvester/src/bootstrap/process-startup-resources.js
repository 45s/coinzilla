import os from "node:os"
import path from "node:path"
import { resolveRuntimeConfig } from "../infrastructure/config/app-config.js"
import { createProviderProcessLockGroup } from "../infrastructure/process/create-provider-process-lock-group.js"
import { resolveProviderInstances } from "./providers/resolve-provider-instances.js"
import { prepareProcessOperationalStateStore, requiresOperationalStateStore } from "./operational-state/prepare-process-operational-state-store.js"
import { getCleanupErrors, isProcessLockReleaseConfirmed } from "../infrastructure/process/process-resource-cleanup.js"
import { createProcessEventPublisher, publishProcessStartedEvidence } from "../infrastructure/process/process-startup-evidence.js"
import { createHarvesterPersistenceComposition } from "../persistence/infrastructure/architecture/persistence-composition.js"
import { assertRequiredPersistenceReady } from "../persistence/infrastructure/architecture/persistence-health.js"
import { resolveRequiredLedgerStores } from "../ledger/infrastructure/resolve-required-ledger-stores.js"

const resolveHostProcessLockDirectory = () =>
  path.join(os.homedir(), ".coinzilla", "harvester", "process-locks")


function createDisabledOrderHistoryPersistenceResult({ profiles, composition, logger }) {
  try {
    logger?.info?.({
      message: "Trading-history persistence is disabled by configuration.",
      persistenceProfile: "tradingHistory",
      persistenceProvider: profiles.tradingHistory.provider,
    })
  } catch {
    // Optional persistence diagnostics must not affect startup.
  }
  const health = composition?.reportHealth("tradingHistory", {
    state: "disabled",
    code: "HARVESTER_TRADING_HISTORY_DISABLED",
  })
  return Object.freeze({
    available: false,
    state: "disabled",
    provider: profiles.tradingHistory.provider,
    code: "HARVESTER_TRADING_HISTORY_DISABLED",
    ...(health === undefined ? {} : { health }),
  })
}

function createOrderHistoryPersistenceFailure({ error, profiles, composition, logger }) {
  const misconfigured = typeof error?.code === "string"
    && error.code.startsWith("HARVESTER_PERSISTENCE_")
  const failureState = misconfigured ? "misconfigured" : "initialization_failed"
  const failureCode = misconfigured
    ? error.code
    : "HARVESTER_ORDER_HISTORY_PERSISTENCE_INITIALIZATION_FAILED"
  try {
    logger?.error?.({
      message: "Order history persistence initialization failed",
      errorName: error?.name ?? "Error",
      errorCode: failureCode,
    })
  } catch {
    // Optional history persistence must never prevent Harvester startup.
  }
  const health = composition?.reportHealth("tradingHistory", {
    state: failureState,
    code: failureCode,
  })
  return Object.freeze({
    available: false,
    state: failureState,
    provider: profiles.tradingHistory.provider,
    code: failureCode,
    ...(health === undefined ? {} : { health }),
  })
}

function createOrderHistoryPersistenceUnavailable({ profiles, composition }) {
  const code = "HARVESTER_ORDER_HISTORY_PERSISTENCE_INITIALIZATION_FAILED"
  const health = composition?.reportHealth("tradingHistory", {
    state: "initialization_failed",
    code,
  })
  return Object.freeze({
    available: false,
    state: "initialization_failed",
    provider: profiles.tradingHistory.provider,
    code,
    ...(health === undefined ? {} : { health }),
  })
}

async function initializeOrderHistoryPersistence({
  runtimeConfig,
  env,
  logger,
  eventBus,
  prepareOrderHistoryPersistence,
  processIdentity,
  errorBuffer,
  composition,
  profiles,
}) {
  try {
    const initializePersistence = () => prepareOrderHistoryPersistence({
      tradingMode: runtimeConfig.tradingMode,
      env,
      logger,
      eventBus,
      runtimeSessionId: processIdentity.runtimeSessionId,
      errorBuffer,
      persistenceConfig: profiles,
      persistenceComposition: composition,
    })
    const persistence = composition
      ? await composition.initializeOnce("tradingHistory", initializePersistence)
      : await initializePersistence()
    if (!persistence) {
      return createOrderHistoryPersistenceUnavailable({
        profiles,
        composition,
      })
    }
    const health = persistence.health ?? composition?.reportHealth("tradingHistory", {
      state: persistence.state ?? "connected",
      code: persistence.code,
    })
    return Object.freeze({
      ...persistence,
      ...(health === undefined ? {} : { health }),
    })
  } catch (error) {
    return createOrderHistoryPersistenceFailure({
      error,
      profiles,
      composition,
      logger,
    })
  }
}

async function prepareOrderHistoryPersistenceResources({
  runtimeConfig,
  env,
  logger,
  eventBus,
  prepareOrderHistoryPersistence,
  processIdentity,
  errorBuffer,
  persistenceComposition,
  persistenceConfig,
}) {
  const composition = persistenceComposition
    ?? (persistenceConfig ? null : createHarvesterPersistenceComposition({ env }))
  const profiles = persistenceConfig ?? composition?.profiles
  if (!profiles.tradingHistory.enabled) {
    return createDisabledOrderHistoryPersistenceResult({ profiles,
composition,
logger })
  }
  return initializeOrderHistoryPersistence({
    runtimeConfig,
    env,
    logger,
    eventBus,
    prepareOrderHistoryPersistence,
    processIdentity,
    errorBuffer,
    composition,
    profiles,
  })
}

async function acquireEnvironmentProcessLock({ provider, acquireProcessLock, logger }) {
  const processLockDirectory = resolveHostProcessLockDirectory()
  const lockResult = await acquireProcessLock({
    journalDirectory: processLockDirectory,
    globalDirectory: processLockDirectory,
    broker: provider.providerType,
    providerInstanceId: provider.providerInstanceId,
    accountId: provider.accountId,
    tradingMode: provider.environment,
    logger,
  })
  if (lockResult?.ok !== true || typeof lockResult.release !== "function") {
    const details = lockResult?.errors?.map((error) => error?.message ?? String(error)).join("; ")
    throw new Error(`Harvester cannot start without the ${provider.providerType} ${provider.environment} environment-scoped single-writer process lock${details ? `: ${details}` : ""}`)
  }
  return lockResult
}

async function releaseProviderProcessLocks({ locks }) {
  const errors = []
  for (const lock of [...locks].reverse()) {
    try {
      const result = await lock.release()
      if (!isProcessLockReleaseConfirmed(result)) {
        errors.push(...getCleanupErrors({
          result,
          fallbackError: new Error("Provider account process-lock release failed"),
        }))
      }
    } catch (error) {
      errors.push(error)
    }
  }
  return errors
}

async function acquireEnvironmentProcessLocks({ providers, acquireProcessLock, logger }) {
  const locks = []
  try {
    for (const provider of providers) {
      locks.push(await acquireEnvironmentProcessLock({
        provider,
        acquireProcessLock,
        logger,
      }))
    }
  } catch (error) {
    const cleanupErrors = await releaseProviderProcessLocks({ locks })
    if (cleanupErrors.length > 0) {
      throw new AggregateError(
        [error, ...cleanupErrors],
        "Harvester provider-account process-lock acquisition failed and rollback cleanup was incomplete",
        { cause: error },
      )
    }
    throw error
  }
  return createProviderProcessLockGroup({
    providers,
    locks,
  })
}

async function resolveConfiguredProviderResources({
  resources,
  env,
  providerAdapterFactories,
  acquireProcessLock,
  logger,
}) {
  resources.providerInstances = resolveProviderInstances({
    appConfig: resources.appConfig,
    env,
    adapterFactories: providerAdapterFactories,
  })
  resources.runtimeConfig = resolveRuntimeConfig({
    tradingMode: resources.providerInstances[0].environment,
    environment: env.NODE_ENV,
  })
  resources.processLock = await acquireEnvironmentProcessLocks({
    providers: resources.providerInstances,
    acquireProcessLock,
    logger,
  })
}

function resolveOperationalStateHealthState({ store, required }) {
  if (store) {
    return "connected"
  }
  return required ? "unavailable" : "not_required"
}

async function initializeOperationalStateResources({
  resources,
  env,
  processIdentity,
  createOperationalStateStore,
  operationalStateRequired,
}) {
  try {
    resources.operationalStateStore = await resources.persistenceComposition.initializeOnce(
      "operationalState",
      () => prepareProcessOperationalStateStore({
        appConfig: resources.appConfig,
        env,
        runtimeSessionId: processIdentity.runtimeSessionId,
        createOperationalStateStore,
      }),
    )
  } catch (error) {
    const misconfigured = typeof error?.code === "string"
      && error.code.startsWith("HARVESTER_PERSISTENCE_")
    resources.persistenceComposition.reportHealth("operationalState", {
      state: misconfigured ? "misconfigured" : "initialization_failed",
      code: misconfigured
        ? error.code
        : "HARVESTER_OPERATIONAL_STATE_INITIALIZATION_FAILED",
    })
    throw error
  }
  const operationalStateHealth = resources.persistenceComposition.reportHealth(
    "operationalState",
    {
      state: resolveOperationalStateHealthState({
        store: resources.operationalStateStore,
        required: operationalStateRequired,
      }),
    },
  )
  assertRequiredPersistenceReady({ status: operationalStateHealth })
}

export async function prepareProcessLedgerPersistence({ resources, options, logger } = {}) {
  resources.requiredLedgerStores = resolveRequiredLedgerStores({
    appConfig: resources.appConfig,
    persistenceConfig: resources.persistenceConfig,
  })
  if (!resources.requiredLedgerStores.includes("mongodb")
    || typeof options.prepareLedgerPersistence !== "function") {
    resources.ledgerPersistence = null
    return
  }
  resources.ledgerPersistence = await resources.persistenceComposition.initializeOnce(
    "ledger",
    () => options.prepareLedgerPersistence({
      env: options.env,
      tradingMode: resources.runtimeConfig?.tradingMode,
      persistenceComposition: resources.persistenceComposition,
      persistenceConfig: resources.persistenceConfig,
      logger,
    }),
  )
}

async function prepareProcessPublicationResources({
  resources,
  options,
  logger,
  processIdentity,
  processStartedDataResult,
}) {
  resources.journalService = options.createJournalService({
    eventBus: resources.eventBus,
    logger,
    processIdentity,
  })
  resources.eventPublisher = createProcessEventPublisher({
    eventBus: resources.eventBus,
    logger,
    journalService: resources.journalService,
    resources,
  })
  resources.orderHistoryPersistence = await prepareOrderHistoryPersistenceResources({
    runtimeConfig: resources.runtimeConfig,
    env: options.env,
    logger,
    eventBus: resources.eventBus,
    prepareOrderHistoryPersistence: options.prepareOrderHistoryPersistence,
    processIdentity,
    errorBuffer: options.errorBuffer,
    persistenceComposition: resources.persistenceComposition,
    persistenceConfig: resources.persistenceConfig,
  })
  await prepareProcessLedgerPersistence({
    resources,
    options,
    logger,
  })
  resources.processStartedPublication = publishProcessStartedEvidence({
    processStartedDataResult,
    resources,
    logger,
  })
}

async function acquireProcessStartupResources({ options, resources, processStartedDataResult } = {}) {
  const {
    createEventBus,
    loadConfig,
    configSource,
    env,
    acquireProcessLock,
    logger,
    processIdentity,
    createOperationalStateStore,
    providerAdapterFactories,
  } = options
  resources.eventBus = createEventBus({ logger })
  resources.appConfig = await loadConfig(configSource)
  const operationalStateRequired = requiresOperationalStateStore({
    appConfig: resources.appConfig,
  })
  resources.persistenceComposition = createHarvesterPersistenceComposition({
    env,
    operationalStateRequired,
    components: resources.appConfig.components,
  })
  resources.persistenceConfig = resources.persistenceComposition.profiles
  await resolveConfiguredProviderResources({
    resources,
    env,
    providerAdapterFactories,
    acquireProcessLock,
    logger,
  })
  await initializeOperationalStateResources({
    resources,
    env,
    processIdentity,
    createOperationalStateStore,
    operationalStateRequired,
  })
  await prepareProcessPublicationResources({
    resources,
    options,
    logger,
    processIdentity,
    processStartedDataResult,
  })
}

async function ensureProcessJournalReady({ journalService } = {}) {
  if (!journalService || typeof journalService.flush !== "function" || !journalService.ready) {
    throw new Error("Harvester trading requires a ready Journal with durable flush() support")
  }
  const readyResult = await journalService.ready
  if (readyResult?.ok !== true) {
    const details = readyResult?.errors?.map((error) => error?.message ?? String(error)).join("; ")
    throw new Error(`Harvester trading cannot start because the Journal is unavailable${details ? `: ${details}` : ""}`)
  }
}

export {
  acquireEnvironmentProcessLocks,
  acquireProcessStartupResources,
  ensureProcessJournalReady,
  prepareOrderHistoryPersistenceResources,
}