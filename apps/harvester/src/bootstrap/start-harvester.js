import { isMarketDataFresh, MARKET_DATA_MAX_AGE_MS } from "../domain/market/is-market-data-fresh.js"
import { BROKER_PORT_METHODS } from "../application/ports/broker.port.js"
import { ensureHarvesterMarketDataProviderIdentities } from "./runtime/market-data-provider-identities.js"
import { createHarvesterPortfolioContext } from "./portfolio/create-harvester-portfolio-context.js"
import {
  connectHarvesterRuntimeBroker,
  createHarvesterReadinessInputs,
  createHarvesterRuntimeResources,
  getSafeStartupErrorCode,
} from "./start-harvester/readiness.js"
import { createHarvesterStartupContext, prepareHarvesterStartupState } from "./startup/create-harvester-startup-context.js"
import {
  createHarvesterAccountSnapshotRuntime,
  createHarvesterMarketDataFreshness,
  createHarvesterPortfolioWorkflow,
  createHarvesterTradingEngineActivator,
  createHarvesterUserDataEventRuntime,
  createHarvesterUserDataRecoveryRuntime,
  initializeHarvesterMarketMetadata,
} from "./start-harvester/runtime-contexts.js"
import { startHarvesterPreflightServices } from "./start-harvester/service-startup.js"
import { createHarvesterMarketDataLifecycle } from "./start-harvester/market-data-lifecycle.js"
import { createHarvesterRuntimeStop, startHarvesterServices } from "./start-harvester/shutdown-lifecycle.js"
export { createHarvesterStartupContext, prepareHarvesterStartupState }
export { createHarvesterPortfolioContext }
import { createCandleHistoryService } from "../use-cases/create-candle-history-service.js"
import { connectBroker } from "./broker/connect-broker.js"
import { createHarvesterRuntimeResult } from "./runtime/create-harvester-runtime-result.js"
import {
  publishInitialUserDataReadiness,
  startPendingUserDataRecovery,
  throwIfStartupCleanupFailed,
} from "./operational-state/harvester-operational-state-startup.js"

// RS-4/RS-5 offline acceptance is complete. RS is enabled by default; pair-level tradingEnvironment controls eligibility.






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

function resolveStrategyMarketDataPairs({
  pairs,
  strategyPolicy,
  executionRoutes = [],
  hasUnownedOpenOrdersForSymbol,
  logger,
} = {}) {
  const marketDataSubscriptionSymbols = new Set(
    strategyPolicy.getMarketDataSubscriptionSymbols({
      pairs,
      hasUnownedOpenOrdersForSymbol,
    }),
  )
  const strategyIdsBySymbol = new Map()
  for (const route of executionRoutes) {
    const strategyIds = strategyIdsBySymbol.get(route.symbol) ?? new Set()
    strategyIds.add(route.strategyId)
    strategyIdsBySymbol.set(route.symbol, strategyIds)
  }
  const strategyBlockedMarketSymbols = Object.entries(pairs)
    .filter(([symbol, pairConfig]) => pairConfig.enabled === true && !marketDataSubscriptionSymbols.has(symbol))
    .map(([symbol]) => symbol)
  if (logger && strategyBlockedMarketSymbols.length > 0) {
    const strategyIds = [...new Set(strategyBlockedMarketSymbols.flatMap((symbol) => [
      ...(strategyIdsBySymbol.get(symbol) ?? []),
    ]))]
    logger.info?.({
      message: "Market data subscriptions skipped for strategy-blocked markets",
      strategyIds: strategyIds.length > 0 ? strategyIds : [StrategyId.COIN_GRABBER],
      symbols: strategyBlockedMarketSymbols,
      reason: "EXTERNAL_ORDERS_POLICY_BLOCK",
    })
  }
  return Object.fromEntries(
    Object.entries(pairs).filter(([symbol]) => marketDataSubscriptionSymbols.has(symbol)),
  )
}
