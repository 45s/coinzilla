import { ensureHarvesterMarketDataProviderIdentities } from "./runtime/market-data-provider-identities.js"
import { createHarvesterPortfolioContext as createHarvesterPortfolioContextUseCase } from "../shared/bootstrap/create-harvester-portfolio-context.js"
import { strategyMetadataById } from "./strategy-metadata.js"
import {
  connectHarvesterRuntimeBroker,
  createHarvesterReadinessInputs,
  createHarvesterRuntimeResources,
} from "./start-harvester/readiness.js"
import { createHarvesterStartupContext, prepareHarvesterStartupState } from "./startup/create-harvester-startup-context.js"
import {
  createHarvesterAccountSnapshotRuntime,
  createHarvesterMarketDataFreshness,
  createHarvesterTradingEngineActivator,
  createHarvesterUserDataEventRuntime,
  createHarvesterUserDataRecoveryRuntime,
} from "../shared/bootstrap/start-harvester-runtime-contexts.js"
import { reportHarvesterStartupFailure } from "./start-harvester/service-startup.js"
import { createHarvesterMarketDataLifecycle } from "./start-harvester/market-data-lifecycle.js"
import { createHarvesterRuntimeStop, startHarvesterServices } from "./start-harvester/shutdown-lifecycle.js"
export { createHarvesterStartupContext, prepareHarvesterStartupState }
export function createHarvesterPortfolioContext({ startup } = {}) {
  return createHarvesterPortfolioContextUseCase({
    startup,
    strategyMetadataById,
  })
}
import { createCandleHistoryService } from "../use-cases/create-candle-history-service.js"
import { createHarvesterCandleHistoryService, getHarvesterOperatorRuntimeSnapshot } from "./harvester-runtime-setup.js"
import { createHarvesterRuntimeResult } from "./runtime/create-harvester-runtime-result.js"
import {
  startPendingUserDataRecovery,
} from "./operational-state/harvester-operational-state-startup.js"

// LPR-4/LPR-5 offline acceptance is complete. LPR is enabled by default; pair-level tradingEnvironment controls eligibility.






function initializeHarvesterCandleHistoryService({ startup, resources }) {
  resources.candleHistoryService = createHarvesterCandleHistoryService({
    createCandleHistoryService,
    broker: resources.broker,
    logger: startup.logger,
    now: startup.now,
    getTradingEngine: () => resources.tradingEngine,
    getMarketDataBroker: startup.getMarketDataBroker,
    marketDataSources: startup.marketDataSources,
    marketDataProviderTypes: startup.marketDataProviderTypes,
    marketDataProviderIdentities: startup.marketDataProviderIdentities,
  })
}

function createHarvesterStartupFailureSnapshotReader({ startup, portfolio, resources }) {
  return {
    getOperatorRuntimeSnapshot: ({ startupBoundary = false } = {}) => getHarvesterOperatorRuntimeSnapshot({
      now: startup.now,
      runtimeStartedAt: startup.runtimeStartedAt,
      userDataState: resources.userDataState,
      brokerName: startup.brokerName,
      tradingEnabled: startup.tradingEnabled,
      tradingMode: startup.tradingMode,
      startupBoundary,
      readinessInputs: createHarvesterReadinessInputs({ startup,
portfolio,
resources }),
    }),
  }
}

async function connectHarvesterRuntimeComponents({ startup, resources, failureSnapshotReader } = {}) {
  try {
    await connectHarvesterRuntimeBroker({ startup,
resources })
  } catch (startupError) {
    await reportHarvesterStartupFailure({
      startup,
      resources,
      accountSnapshots: failureSnapshotReader,
      startupError,
      component: "BROKER",
      fallbackCode: "BROKER_CONNECTION_FAILED",
    })
    throw startupError
  }
  try {
    initializeHarvesterCandleHistoryService({ startup,
resources })
  } catch (startupError) {
    await reportHarvesterStartupFailure({
      startup,
      resources,
      accountSnapshots: failureSnapshotReader,
      startupError,
      component: "CANDLE_HISTORY",
      fallbackCode: "CANDLE_HISTORY_SERVICE_INIT_FAILED",
    })
    throw startupError
  }
}

async function createHarvesterRuntimeComponents({ startup, portfolio }) {
  const resources = createHarvesterRuntimeResources()
  resources.userDataState.accountRecoverySnapshotRequired =
    startup.processContinuity?.accountRecoverySnapshotRequired === true
  resources.userDataState.accountRecoverySnapshotWasRequired =
    resources.userDataState.accountRecoverySnapshotRequired
  const failureSnapshotReader = createHarvesterStartupFailureSnapshotReader({
    startup,
    portfolio,
    resources,
  })
  await connectHarvesterRuntimeComponents({
    startup,
    resources,
    failureSnapshotReader,
  })
  const accountSnapshots = createHarvesterAccountSnapshotRuntime({
    startup,
    portfolio,
    resources,
  })
  const userDataEvents = createHarvesterUserDataEventRuntime({
    startup,
    portfolio,
    resources,
    accountSnapshots,
  })
  const recoveryRuntime = createHarvesterUserDataRecoveryRuntime({
    startup,
    resources,
    accountSnapshots,
    userDataEvents,
  })
  const freshness = createHarvesterMarketDataFreshness({ startup })
  const marketDataLifecycle = createHarvesterMarketDataLifecycle({
    startup,
    portfolio,
    resources,
    freshness,
    accountSnapshots,
  })
  const activateTradingEngine = createHarvesterTradingEngineActivator({
    startup,
    portfolio,
    resources,
    freshness,
  })
  return {
    resources,
    accountSnapshots,
    userDataEvents,
    recoveryRuntime,
    marketDataLifecycle,
    activateTradingEngine,
  }
}

export async function startHarvester(options = {}) {
  const startup = await createHarvesterStartupContext({ options })
  const portfolio = createHarvesterPortfolioContext({ startup })
  ensureHarvesterMarketDataProviderIdentities({
    startup,
    portfolio,
  })
  const components = await createHarvesterRuntimeComponents({
    startup,
    portfolio,
  })
  await startHarvesterServices({
    startup,
    portfolio,
    ...components,
  })
  const completeStartup = () => {
    if (components.resources.userDataState.startupComplete) {
      return
    }
    components.resources.userDataState.startupComplete = true
    startPendingUserDataRecovery({
      userDataState: components.resources.userDataState,
      startUserDataRecovery: components.recoveryRuntime.startUserDataRecovery,
    })
  }
  if (!startup.deferMarketDataStart) {
    completeStartup()
  }
  const stop = createHarvesterRuntimeStop({
    startup,
    resources: components.resources,
    accountSnapshots: components.accountSnapshots,
    userDataEvents: components.userDataEvents,
    marketDataLifecycle: components.marketDataLifecycle,
  })
  return createHarvesterRuntimeResult({
    startup,
    portfolio,
    resources: components.resources,
    accountSnapshots: components.accountSnapshots,
    stop,
    userDataEvents: components.userDataEvents,
    marketDataLifecycle: components.marketDataLifecycle,
    completeStartup,
  })
}
