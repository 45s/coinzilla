import { execFileSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import { defaultLogger, SystemCustomError } from "@coinzilla/utils"
import { createTradingHistoryQueryRepository } from "../../persistence/infrastructure/trading-history-query-repository.js"
import { createBitunixFuturesMarketDataClient } from "../../infrastructure/http/bitunix-futures-market-data.js"
import { createBitunixFuturesTradingConsoleAdapter } from "../../trading-console/bootstrap/create-bitunix-futures-trading-console-adapter.js"
import { createTradingHistoryQueries } from "../../use-cases/trading-history/queries.js"
import { startTradingHistoryApiServer } from "../../infrastructure/http/trading-history-api.js"
import { createScenarioRunnerHost } from "../../infrastructure/http/create-scenario-runner-host.js"
import { createLedgerSynchronization } from "../../ledger/use-cases/synchronize-ledger.js"
import { createLedgerQueries } from "../../ledger/use-cases/ledger-queries.js"
import { createLedgerStoreCoordinator } from "../../ledger/infrastructure/ledger-store-coordinator.js"
import { subscribeLiveLedgerExecutions } from "../../ledger/infrastructure/subscribe-live-ledger-executions.js"
import { createUnavailableScenarioAdapter } from "../../infrastructure/scenario-runner/create-unavailable-scenario-adapter.js"
import { createProcessScenarioAdapter } from "../../infrastructure/scenario-runner/create-process-scenario-adapter.js"
import { createLinuxBubblewrapSandboxLauncher } from "../../infrastructure/scenario-runner/create-linux-bubblewrap-sandbox-launcher.js"
import { createNodeGuardedSimulationLauncher } from "../../infrastructure/scenario-runner/create-node-guarded-simulation-launcher.js"
import { SCENARIO_WORKER_ADAPTERS } from "../../../test/scenarios/shared/worker-adapters.js"
import { getScenarioRunnerStrategyRegistrations } from "../../../test/scenarios/shared/scenario-runner-strategy-registrations.js"
import { createYoutubeManagerFeature } from "../../youtube-manager/bootstrap/create-youtube-manager-feature.js"

const DEFAULT_API_HOST = "127.0.0.1"
const DEFAULT_API_PORT = 4201

export class TradingHistoryApiStartupError extends SystemCustomError {
  constructor({ message, code, environment, cause } = {}) {
    super(message, {
      code,
      context: {
        environment,
      },
      ...(cause === undefined ? {} : { cause }),
    })
  }
}

function resolveTradingHistoryApiEnvironment({ env, environment } = {}) {
  const selectedEnvironment = environment ?? env.TRADING_MODE
  if (selectedEnvironment !== "testnet" && selectedEnvironment !== "live") {
    throw new TradingHistoryApiStartupError({
      message: "The Harvester trading-history API requires an explicit TESTNET or LIVE environment.",
      code: "HARVESTER_TRADING_HISTORY_API_CONFIGURATION_INVALID",
      environment: selectedEnvironment ?? "unknown",
    })
  }
  return selectedEnvironment
}

function resolveTradingHistoryApiPort({ env, environment } = {}) {
  const port = env.HARVESTER_API_PORT === undefined
    ? DEFAULT_API_PORT
    : Number(env.HARVESTER_API_PORT)
  if (!Number.isSafeInteger(port) || port < 0 || port > 65_535) {
    throw new TradingHistoryApiStartupError({
      message: "HARVESTER_API_PORT must be an integer between 0 and 65535.",
      code: "HARVESTER_TRADING_HISTORY_API_CONFIGURATION_INVALID",
      environment,
    })
  }
  return port
}

function resolveStartupConfiguration({ env, environment } = {}) {
  const selectedEnvironment = resolveTradingHistoryApiEnvironment({
    env,
    environment,
  })
  return Object.freeze({
    environment: selectedEnvironment,
    host: DEFAULT_API_HOST,
    port: resolveTradingHistoryApiPort({
      env,
      environment: selectedEnvironment,
    }),
  })
}

function validateApiDependencies({ database, eventBus, environment }) {
  if (database !== undefined && database !== null && typeof database.prepare !== "function") {
    throw new TradingHistoryApiStartupError({
      message: "The supplied Harvester relational trading-history database handle is invalid.",
      code: "HARVESTER_TRADING_HISTORY_API_DATABASE_UNAVAILABLE",
      environment,
    })
  }
  if (!eventBus || typeof eventBus.subscribe !== "function") {
    throw new TradingHistoryApiStartupError({
      message: "The Harvester EventBus is unavailable; the local runtime API cannot start.",
      code: "HARVESTER_TRADING_HISTORY_API_EVENT_BUS_UNAVAILABLE",
      environment,
    })
  }
}

const HARVESTER_REPOSITORY_ROOT = fileURLToPath(new URL("../../../../..", import.meta.url))
const GIT_COMMIT_SHA_PATTERN = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i

function resolveScenarioRunnerSourceRevision({ env } = {}) {
  const configuredRevision = env.COINZILLA_SOURCE_REVISION
  if (configuredRevision !== undefined) {
    return typeof configuredRevision === "string" && GIT_COMMIT_SHA_PATTERN.test(configuredRevision)
      ? configuredRevision.toLowerCase()
      : null
  }
  try {
    const sourceRevision = execFileSync("git", [
      "-C", HARVESTER_REPOSITORY_ROOT, "rev-parse", "--verify", "HEAD",
    ], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim()
    if (!GIT_COMMIT_SHA_PATTERN.test(sourceRevision)) {
      return null
    }
    const worktreeStatus = execFileSync("git", [
      "-C", HARVESTER_REPOSITORY_ROOT, "status", "--porcelain", "--untracked-files=all",
    ], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim()
    return worktreeStatus ? null : sourceRevision.toLowerCase()
  } catch {
    return null
  }
}

function createScenarioRunnerAdapters({ env, platform }) {
  let launcher
  let unavailableReason

  if (platform === "linux") {
    if (env.HARVESTER_SCENARIO_SANDBOX !== "linux-bubblewrap") {
      unavailableReason = "The verified Linux OS sandbox is not configured; set HARVESTER_SCENARIO_SANDBOX=linux-bubblewrap."
    } else {
      try {
        launcher = createLinuxBubblewrapSandboxLauncher()
      } catch {
        unavailableReason = "The configured Linux Bubblewrap/prlimit sandbox failed verification."
      }
    }
  } else if (platform === "win32" && env.NODE_ENV !== "production") {
    try {
      launcher = createNodeGuardedSimulationLauncher()
    } catch {
      unavailableReason = "The Windows development guarded-simulation worker could not be initialized."
    }
  } else if (platform === "win32") {
    unavailableReason = "Windows production requires a verified OS sandbox; the Node guarded-simulation launcher is development-only."
  } else {
    unavailableReason = "No verified OS sandbox is available on this host platform."
  }

  return SCENARIO_WORKER_ADAPTERS.map(({ strategyId }) => {
    if (!launcher) {
      return createUnavailableScenarioAdapter({
        strategyId,
        reason: `${unavailableReason} ${strategyId} scenario execution remains blocked.`,
      })
    }
    try {
      return createProcessScenarioAdapter({
        strategyId,
        spawnSandboxedWorker: launcher,
      })
    } catch {
      return createUnavailableScenarioAdapter({
        strategyId,
        reason: `${strategyId} scenario execution could not initialize its isolated worker adapter.`,
      })
    }
  })
}

function createUnavailableTradingHistoryQueries() {
  const unavailable = () => ({
    ok: false,
    errors: [{
      code: "HARVESTER_TRADING_HISTORY_PERSISTENCE_UNAVAILABLE",
      message: "Persisted trading history is unavailable because relational history persistence is not ready.",
    }],
  })
  return Object.freeze({
    getSummary: unavailable,
    listOrders: unavailable,
    getOrder: unavailable,
    listFills: unavailable,
    getFill: unavailable,
    listCommissions: unavailable,
  })
}

function createQueryFacade({ database }) {
  if (!database) {
    return createUnavailableTradingHistoryQueries()
  }
  const repository = createTradingHistoryQueryRepository({ database })
  return createTradingHistoryQueries({ repository })
}

function mapLedgerAccount(accountRuntime) {
  return {
    environment: accountRuntime.tradingMode ?? accountRuntime.environment,
    providerIdentity: {
      providerType: accountRuntime.providerType,
      providerInstanceId: accountRuntime.providerInstanceId,
      accountId: accountRuntime.accountId,
    },
    symbols: accountRuntime.executionSymbols ?? [],
    broker: accountRuntime.getBrokerHistoryReader?.(),
    getMarketMetadata: accountRuntime.getMarketMetadata,
  }
}

function resolveLedgerAccounts({ runtime } = {}) {
  if (Array.isArray(runtime?.accountRuntimes)) {
    return runtime.accountRuntimes.map(mapLedgerAccount)
  }
  if (!runtime) {
    return []
  }
  return [mapLedgerAccount(runtime)]
}

function createUnavailableLedgerFacade({ ledgerPersistence, getStorageStatus } = {}) {
  return Object.freeze({
    available: false,
    code: ledgerPersistence?.code ?? "LEDGER_STORES_NOT_CONFIGURED",
    getStorageStatus: getStorageStatus
      ?? ledgerPersistence?.getStorageStatus
      ?? (async () => Object.freeze({
        state: "not_configured",
        configured: false,
        databaseName: null,
        checkedAt: new Date().toISOString(),
        latencyMs: null,
        collections: null,
        errorCode: "LEDGER_STORES_NOT_CONFIGURED",
      })),
  })
}

function logLedgerAccountAvailability({ logger, accounts } = {}) {
  if (accounts.length === 0) {
    try {
      logger?.warn?.({
        message: "Ledger has no active provider account runtimes; history synchronization is unavailable",
        component: "ledger-history-sync",
        errorCode: "LEDGER_NO_ACTIVE_ACCOUNTS",
      })
    } catch {
      // Optional Ledger diagnostics must not interrupt API startup.
    }
    return
  }
  for (const account of accounts) {
    const missingBroker = !account.broker
    const missingSymbols = account.symbols.length === 0
    if (!missingBroker && !missingSymbols) {
      continue
    }
    try {
      logger?.warn?.({
        message: "Ledger account cannot synchronize broker history",
        component: "ledger-history-sync",
        environment: account.environment,
        ...account.providerIdentity,
        errorCode: "LEDGER_BROKER_HISTORY_UNAVAILABLE",
        brokerHistoryReaderAvailable: !missingBroker,
        executionSymbolCount: account.symbols.length,
      })
    } catch {
      // Optional Ledger diagnostics must not interrupt API startup.
    }
  }
}

function subscribeLedgerLiveFills({ eventBus, accounts, synchronization, logger } = {}) {
  return subscribeLiveLedgerExecutions({
    eventBus,
    accounts,
    synchronization,
    logger,
  })
}

function createLedgerSynchronizationActions({ accounts, synchronization, storeCoordinator } = {}) {
  async function startSynchronization({ rebuild = false } = {}) {
    if (typeof rebuild !== "boolean") {
      throw new TypeError("Ledger synchronization rebuild option must be a boolean")
    }
    return accounts.map((account) => {
      if (!account.broker || account.symbols.length === 0) {
        return {
          status: "unavailable",
          code: "LEDGER_BROKER_HISTORY_UNAVAILABLE",
          environment: account.environment,
          providerIdentity: account.providerIdentity,
        }
      }
      return {
        ...synchronization.start({
          ...account,
          forceRebuild: rebuild,
        }),
        environment: account.environment,
        providerIdentity: account.providerIdentity,
      }
    })
  }

  async function getSynchronizationStatuses() {
    return Promise.all(accounts.map(async (account) => ({
      environment: account.environment,
      providerIdentity: account.providerIdentity,
      status: await synchronization.getStatus(account),
      projectionConvergence: await storeCoordinator.getProjectionConvergence(account),
    })))
  }

  return {
    startSynchronization,
    getSynchronizationStatuses,
  }
}

function createLedgerFacadeServices({ storeCoordinator, runtime, eventBus, logger } = {}) {
  const accounts = resolveLedgerAccounts({ runtime })
  logLedgerAccountAvailability({
    logger,
    accounts,
  })
  const synchronization = createLedgerSynchronization({
    executionRepository: storeCoordinator.executionRepository,
    orderRepository: storeCoordinator.orderRepository,
    cursorRepository: storeCoordinator.cursorRepository,
    positionRepositories: storeCoordinator.positionRepositories,
    missingRequiredStores: storeCoordinator.missingRequiredStores,
    logger,
  })
  const queries = createLedgerQueries({
    executionRepository: storeCoordinator.executionRepository,
    positionRepository: storeCoordinator.positionRepository,
    orderRepository: storeCoordinator.orderRepository,
    logger,
  })
  const liveFillSubscription = subscribeLedgerLiveFills({
    eventBus,
    accounts,
    synchronization,
    logger,
  })
  const synchronizationActions = createLedgerSynchronizationActions({
    accounts,
    synchronization,
    storeCoordinator,
  })
  return {
    accounts,
    queries,
    liveFillSubscription,
    synchronizationActions,
  }
}

function createLedgerSnapshotReader({ accounts, queries, storeCoordinator } = {}) {
  return async function getSnapshot() {
    const [snapshot, storageStatus, projectionConvergence] = await Promise.all([
      queries.getSnapshot({ accounts }),
      storeCoordinator.getStorageStatus(),
      Promise.all(accounts.map(async (account) => ({
        environment: account.environment,
        providerIdentity: account.providerIdentity,
        ...(await storeCoordinator.getProjectionConvergence(account)),
      }))),
    ])
    return Object.freeze({
      ...snapshot,
      storageStatus,
      projectionConvergence: Object.freeze(projectionConvergence),
    })
  }
}

function createLedgerFacade({
  runtime,
  ledgerPersistence,
  orderHistoryPersistence,
  requiredStores,
  eventBus,
  logger,
} = {}) {
  const storeCoordinator = createLedgerStoreCoordinator({
    ledgerPersistence,
    orderHistoryPersistence,
    requiredStores,
    logger,
  })
  if (!storeCoordinator.available) {
    return createUnavailableLedgerFacade({
      ledgerPersistence: {
        ...ledgerPersistence,
        code: storeCoordinator.code ?? ledgerPersistence?.code,
      },
      getStorageStatus: storeCoordinator.getStorageStatus,
    })
  }
  const services = createLedgerFacadeServices({
    storeCoordinator,
    runtime,
    eventBus,
    logger,
  })
  return Object.freeze({
    available: true,
    getSnapshot: createLedgerSnapshotReader({
      accounts: services.accounts,
      queries: services.queries,
      storeCoordinator,
    }),
    getStorageStatus: storeCoordinator.getStorageStatus,
    ...services.synchronizationActions,
    startStartupSynchronization: () => services.synchronizationActions.startSynchronization(),
    close: () => services.liveFillSubscription.unsubscribe(),
  })
}

async function openApiServer({
  startServer,
  configuration,
  queries,
  logger,
  eventBus,
  operator,
  exchangeAccounts,
  subscribeExchangeAccountUpdates,
  marketData,
  runnerHost,
  ledger,
  tradingConsole,
  youtubeManagerRequestHandler,
}) {
  return startServer({
    queries,
    environment: configuration.environment,
    host: configuration.host,
    port: configuration.port,
    logger,
    eventBus,
    ...(operator === undefined ? {} : { operator }),
    exchangeAccounts,
    subscribeExchangeAccountUpdates,
    marketData,
    tradingConsoles: { "bitunix:futures": tradingConsole },
    scenarioRunner: runnerHost.runner,
    scenarioRunnerCatalog: runnerHost.catalog,
    ledger,
    ...(typeof youtubeManagerRequestHandler === "function" ? { youtubeManagerRequestHandler } : {}),
  })
}

/**
 * Start the local trading-history HTTP and WebSocket API inside the existing Harvester process.
 * The API owns neither Harvester's shared database nor its EventBus.
 */
async function closeApiResource({ resource, errors } = {}) {
  if (typeof resource?.close !== "function") {
    return
  }
  try {
    await resource.close()
  } catch (error) {
    errors.push(error)
  }
}

async function closeApiResources({ resources, message } = {}) {
  const errors = []
  await closeApiResource({
    resource: resources.tradingConsole,
    errors,
  })
  await closeApiResource({
    resource: resources.runner,
    errors,
  })
  await closeApiResource({
    resource: resources.server,
    errors,
  })
  await closeApiResource({
    resource: resources.youtubeManager,
    errors,
  })
  await closeApiResource({
    resource: resources.ledger,
    errors,
  })
  await closeApiResource({
    resource: resources.ledgerPersistence,
    errors,
  })
  if (errors.length > 0) {
    throw new AggregateError(errors, message)
  }
}

function createStartedApiService({
  server,
  runnerHost,
  ledger,
  ledgerPersistence,
  tradingConsole,
  youtubeManager,
} = {}) {
  return Object.freeze({
    address: server.address,
    close: () => closeApiResources({
      resources: {
        tradingConsole,
        runner: runnerHost?.runner,
        server,
        youtubeManager,
        ledger,
        ledgerPersistence,
      },
      message: "Harvester API shutdown failed",
    }),
  })
}
function createTradingHistoryScenarioRunnerHost({ eventBus, env, platform } = {}) {
  return createScenarioRunnerHost({
    eventBus,
    adapters: createScenarioRunnerAdapters({
      env,
      platform,
    }),
    strategyRegistrations: getScenarioRunnerStrategyRegistrations(),
    sourceRevision: resolveScenarioRunnerSourceRevision({ env }),
  })
}


function startStartupLedgerSynchronization({ startSynchronization, logger } = {}) {
  if (typeof startSynchronization !== "function") {
    return
  }
  Promise.resolve()
    .then(() => startSynchronization())
    .catch((error) => {
      try {
        logger?.error?.({
          message: "Automatic Ledger history synchronization could not start",
          component: "ledger-history-sync",
          errorName: error?.name ?? "Error",
          errorCode: error?.code ?? "LEDGER_STARTUP_SYNCHRONIZATION_FAILED",
        })
      } catch {
        // Optional Ledger diagnostics must never interrupt trading startup.
      }
    })
}

function createTradingHistoryApiContext({
  database,
  runtime,
  ledgerPersistence,
  orderHistoryPersistence,
  requiredStores,
  eventBus,
  logger,
  env,
  platform,
} = {}) {
  const queries = createQueryFacade({ database })
  const ledgerFacade = createLedgerFacade({
    runtime,
    ledgerPersistence,
    orderHistoryPersistence,
    requiredStores,
    eventBus,
    logger,
  })
  const { startStartupSynchronization, ...ledger } = ledgerFacade
  const runnerHost = createTradingHistoryScenarioRunnerHost({
    eventBus,
    env,
    platform,
  })
  return {
    queries,
    ledger,
    runnerHost,
    startStartupSynchronization,
  }
}

async function createStartedBitunixConsole({ env, logger }) {
  const tradingConsole = createBitunixFuturesTradingConsoleAdapter({
    env,
    logger,
  })
  await tradingConsole.start?.()
  return tradingConsole
}

async function initializeOptionalYoutubeManager({ env, logger } = {}) {
  if (typeof env?.YOUTUBE_MANAGER_PAIRING_CODE !== "string"
    || env.YOUTUBE_MANAGER_PAIRING_CODE.length < 32) {
    return null
  }
  try {
    return await createYoutubeManagerFeature({
      env,
      logger,
    })
  } catch (error) {
    try {
      logger?.warn?.({
        message: "Optional YouTube integration is unavailable; Harvester trading and its existing API will continue.",
        component: "youtube-manager",
        errorName: error?.name ?? "Error",
        errorCode: error?.code ?? "YOUTUBE_MANAGER_INITIALIZATION_FAILED",
      })
    } catch {
      // Optional feature diagnostics must not affect trading startup.
    }
    return null
  }
}

async function cleanupFailedApiStartup({ tradingConsole, runnerHost, ledger, youtubeManager }) {
  await closeApiResources({
    resources: {
      tradingConsole,
      runner: runnerHost?.runner,
      youtubeManager,
      ledger,
    },
    message: "Harvester API startup cleanup failed",
  })
}

async function openConfiguredTradingHistoryApi(options = {}) {
  const context = createTradingHistoryApiContext(options)
  let tradingConsole
  let youtubeManager
  try {
    youtubeManager = await initializeOptionalYoutubeManager({
      env: options.env,
      logger: options.logger,
    })
    tradingConsole = await createStartedBitunixConsole(options)
    const server = await openApiServer({
      ...options,
      ...context,
      tradingConsole,
      youtubeManagerRequestHandler: youtubeManager?.requestHandler,
    })
    startStartupLedgerSynchronization({
      startSynchronization: context.startStartupSynchronization,
      logger: options.logger,
    })
    return {
      server,
      ledger: context.ledger,
      runnerHost: context.runnerHost,
      tradingConsole,
      youtubeManager,
    }
  } catch (error) {
    try {
      await cleanupFailedApiStartup({
        tradingConsole,
        runnerHost: context.runnerHost,
        ledger: context.ledger,
        youtubeManager,
      })
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        "Harvester API startup and resource cleanup both failed",
        { cause: cleanupError },
      )
    }
    throw error
  }
}

export async function startTradingHistoryApi({
  database,
  ledgerPersistence,
  orderHistoryPersistence,
  requiredStores = ["mongodb"],
  runtime,
  env = process.env,
  environment,
  logger = defaultLogger,
  eventBus,
  operator,
  exchangeAccounts = [],
  subscribeExchangeAccountUpdates,
  marketData = createBitunixFuturesMarketDataClient(),
  startServer = startTradingHistoryApiServer,
  platform = process.platform,
} = {}) {
  const configuration = resolveStartupConfiguration({
    env,
    environment,
  })
  validateApiDependencies({
    database,
    eventBus,
    environment: configuration.environment,
  })
  const {
    server,
    ledger,
    runnerHost,
    tradingConsole,
    youtubeManager,
  } = await openConfiguredTradingHistoryApi({
    configuration,
    startServer,
    database,
    runtime,
    ledgerPersistence,
    orderHistoryPersistence,
    requiredStores,
    eventBus,
    logger,
    env,
    platform,
    operator,
    exchangeAccounts,
    subscribeExchangeAccountUpdates,
    marketData,
  })
  return createStartedApiService({
    server,
    runnerHost,
    ledger,
    ledgerPersistence,
    tradingConsole,
    youtubeManager,
  })
}
