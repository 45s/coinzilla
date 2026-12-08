import os from "node:os"
import path from "node:path"
import { resolveRuntimeConfig } from "../../domain/app-config.js"
import { createProviderProcessLockGroup } from "../../infrastructure/process/create-provider-process-lock-group.js"
import { resolveProviderInstances } from "../providers/resolve-provider-instances.js"
import { prepareProcessOperationalStateStore } from "../operational-state/prepare-process-operational-state-store.js"
import { getCleanupErrors, isProcessLockReleaseConfirmed } from "../../infrastructure/process/process-resource-cleanup.js"
import { createProcessEventPublisher, publishProcessStartedEvidence } from "../../infrastructure/process/process-startup-evidence.js"

const resolveHostProcessLockDirectory = () =>
  path.join(os.homedir(), ".coinzilla", "harvester", "process-locks")


async function prepareOrderHistoryPersistenceResources({
  runtimeConfig,
  env,
  logger,
  eventBus,
  prepareOrderHistoryPersistence,
  processIdentity,
  errorBuffer,
}) {
  try {
    return await prepareOrderHistoryPersistence({
      tradingMode: runtimeConfig.tradingMode,
      env,
      logger,
      eventBus,
      runtimeSessionId: processIdentity.runtimeSessionId,
      errorBuffer,
    })
  } catch (error) {
    try {
      logger?.error?.({
        message: "Order history persistence is unavailable",
        errorName: error?.name ?? "Error",
        errorCode: error?.code ?? "HARVESTER_ORDER_HISTORY_PERSISTENCE_FAILED",
      })
    } catch {
      // Optional history persistence must never prevent Harvester startup.
    }
    return null
  }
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
    createJournalService,
    prepareOrderHistoryPersistence,
    providerAdapterFactories,
  } = options
  resources.eventBus = createEventBus({ logger })
  resources.appConfig = await loadConfig(configSource)
  await resolveConfiguredProviderResources({
    resources,
    env,
    providerAdapterFactories,
    acquireProcessLock,
    logger,
  })
  resources.operationalStateStore = await prepareProcessOperationalStateStore({
    appConfig: resources.appConfig,
    env,
    runtimeSessionId: processIdentity.runtimeSessionId,
    createOperationalStateStore,
  })
  resources.journalService = createJournalService({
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
    env,
    logger,
    eventBus: resources.eventBus,
    prepareOrderHistoryPersistence,
    processIdentity,
    errorBuffer: options.errorBuffer,
  })
  resources.processStartedPublication = publishProcessStartedEvidence({
    processStartedDataResult,
    resources,
    logger,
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