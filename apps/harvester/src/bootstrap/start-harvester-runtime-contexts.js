import { isMarketDataFresh } from "../domain/market/is-market-data-fresh.js"
import { StrategyId } from "../shared/domain/strategy-ids.js"
import { createStopWorkflow as createAggressiveStopWorkflow,
resolveAggressiveSellFillAllocations } from "../strategies/coin-grabber/aggressive/index.js"
import { createLatestTransitionEvaluator } from "./create-latest-transition-evaluator.js"
import { createHarvesterTradingEngine as createHarvesterTradingEngineFactory } from "./create-harvester-trading-engine.js"
import {
  GC_AGGRESSIVE_CONFIG,
  GC_AGGRESSIVE_RUNTIME_ACCEPTANCE_COMPLETE,
} from "../../config/strategies/gc-aggressive.js"
import { createStrategyLogger } from "../application/logging/create-strategy-logger.js"
import { createGridRuntimeComposition, createGridSubmissionPolicy, validateGridMarketTradingReadiness } from "../strategies/grid/index.js"
import { HARVESTER_EVENT_NAMES } from "../application/events/event-names.js"
import { mapUserDataReadinessChangedData } from "../application/events/user-data-readiness-event-dto.js"
import { publishLifecycleEvent } from "../application/events/publish-lifecycle-event.js"
import {
  conservativeStrategyPolicy,
} from "../strategies/coin-grabber/conservative/index.js"
import { createPortfolioWorkflow } from "../use-cases/create-portfolio-workflow.js"
import {
  assertStrategyPortfolioCapabilities,
  createStrategyPortfolioCapabilitiesFactory,
} from "./create-strategy-portfolio-capabilities-factory.js"
import {
  createLegacyPosition,
  createLegacyPositionAccounting,
  createLegacyPositionReducerActionAuthorizer,
  createLegacyPositionReducerOrderSubmitter,
  createLegacyPositionReducerSubmissionPolicy,
  handleLegacyPositionReducerOrderStatus,
} from "../strategies/legacy-position-reducer/index.js"
import { validateMarketTradingReadiness } from "../domain/market/validate-market-trading-readiness.js"
import { createAccountIntegritySafetyHalt } from "../use-cases/create-account-integrity-safety-halt.js"
import { createAccountSnapshotManager } from "./account/create-account-snapshot-manager.js"
import { loadMarketMetadata } from "./market/load-market-metadata.js"
import { createUserDataEventHandler } from "./user-data/create-user-data-event-handler.js"
import { createExchangeAccountMonitorObserver } from "./user-data/create-exchange-account-monitor-observer.js"
import { createUserDataObservationHandler } from "./user-data/create-user-data-observation-handler.js"
import { createUserDataStatusHandler } from "./user-data/create-user-data-status-handler.js"
import { createUserDataRecoveryHandler } from "./user-data/create-user-data-recovery-handler.js"
import {
  createHarvesterTradingEngine,
  drainHarvesterUserDataEvents,
  getHarvesterOperatorRuntimeSnapshot,
  handleHarvesterUserDataStatus,
  isHarvesterMarketBookFresh,
  isHarvesterMarketPriceFresh,
  resumeHarvesterDeferredStrategyEvaluations,
} from "./harvester-runtime-setup.js"
import { createHarvesterReadinessInputs } from "./start-harvester/readiness.js"

function createHarvesterAccountSnapshotRuntime({ startup,
  portfolio,
  resources } = {}) {
  const { userDataState } = resources
  const getOperatorRuntimeSnapshot = ({ startupBoundary = false } = {}) => getHarvesterOperatorRuntimeSnapshot({
    now: startup.now,
    runtimeStartedAt: startup.runtimeStartedAt,
    userDataState,
    brokerName: startup.brokerName,
    tradingEnabled: startup.tradingEnabled,
    tradingMode: startup.tradingMode,
    startupBoundary,
    readinessInputs: createHarvesterReadinessInputs({ startup,
portfolio,
resources }),
  })
  startup.accountSnapshotManagerRef.current = createAccountSnapshotManager({
    broker: resources.broker,
    eventPublisher: startup.eventPublisher,
    marketMetadata: portfolio.marketMetadata,
    getPortfolio: portfolio.getPortfolio,
    getAdditionalTrackedBaseQuantity: portfolio.getAdditionalTrackedBaseQuantity,
    getAdditionalTrackedQuoteCashFlow: portfolio.getAdditionalTrackedQuoteCashFlow,
    getTradingEngine: () => resources.tradingEngine,
    getRecoveredState: () => portfolio.recoveredState,
    getHasCanonicalOwnershipReconciliation: () => resources.hasCanonicalOwnershipReconciliation,
    logger: startup.logger,
    now: startup.now,
    monotonicNow: () => globalThis.performance.now(),
    runtimeSessionId: startup.runtimeSessionId,
    operationalStateStore: startup.operationalStateStore,
  })
  const {
    refreshAccountSnapshot,
    publishOpenOrdersSnapshot,
    publishClosingOpenOrdersSnapshot,
    publishAccountSnapshot,
  } = startup.accountSnapshotManagerRef.current
  const resumeDeferredStrategyEvaluations = () => resumeHarvesterDeferredStrategyEvaluations({
    tradingEngine: resources.tradingEngine,
    userDataState,
    logger: startup.logger,
  })
  const cancelOwnedBuysAfterAccountingFailure = createAccountIntegritySafetyHalt({
    getTradingEngine: () => resources.tradingEngine,
    isStopped: () => userDataState.stopped || userDataState.shutdownRequested,
    logger: startup.logger,
  })
  return {
    getOperatorRuntimeSnapshot,
    refreshAccountSnapshot,
    publishOpenOrdersSnapshot,
    publishClosingOpenOrdersSnapshot,
    publishAccountSnapshot,
    getAccountReadinessSnapshot: () => startup.accountSnapshotManagerRef.current.getReadinessSnapshot(),
    resumeDeferredStrategyEvaluations,
    cancelOwnedBuysAfterAccountingFailure,
  }
}

function createHarvesterUserDataEventRuntime({ startup,
  portfolio,
  resources,
  accountSnapshots } = {}) {
  const { userDataState } = resources
  const handleUserDataEvent = createUserDataEventHandler({
    state: userDataState,
    getTradingEngine: () => resources.tradingEngine,
    isTradingEnabled: () => startup.tradingEnabled,
    isStopped: () => userDataState.stopped || userDataState.shutdownRequested,
    logger: startup.logger,
    onUserDataEvent: createExchangeAccountMonitorObserver({
      onUserDataEvent: async (input = {}) => {
        await startup.onUserDataEvent(input)
      },
      listeners: resources.exchangeAccountUpdateListeners,
      logger: startup.logger,
    }),
    getPortfolio: portfolio.getPortfolio,
    getRecoveryLedger: portfolio.getRecoveryLedger,
    updatePortfolio: portfolio.updatePortfolio,
    updateTradingAccounting: portfolio.updateTradingAccounting,
    refreshAccountSnapshot: accountSnapshots.refreshAccountSnapshot,
    cancelOwnedBuysAfterAccountingFailure: accountSnapshots.cancelOwnedBuysAfterAccountingFailure,
    resumeDeferredStrategyEvaluations: accountSnapshots.resumeDeferredStrategyEvaluations,
    onSafetyBlockerRaised: startup.onSafetyBlockerRaised,
  })
  const handleUserDataObservation = createUserDataObservationHandler({
    logger: startup.logger,
  })
  return {
    handleUserDataEvent,
    handleUserDataObservation,
    drainUserDataEvents: () => drainHarvesterUserDataEvents({ userDataState }),
  }
}

function createHarvesterUserDataRecoveryRuntime({ startup,
  resources,
  accountSnapshots,
  userDataEvents } = {}) {
  const { userDataState } = resources
  const startUserDataRecovery = createUserDataRecoveryHandler({
    enabled: startup.appConfig.components?.recovery?.enabled !== false,
    state: userDataState,
    isStopped: () => userDataState.stopped || userDataState.shutdownRequested,
    getUserDataSubscription: () => resources.userDataSubscription,
    getTradingEngine: () => resources.tradingEngine,
    tradingEnabled: startup.tradingEnabled,
    broker: resources.broker,
    drainUserDataEvents: userDataEvents.drainUserDataEvents,
    setCanonicalOwnershipReconciled: (value) => { resources.hasCanonicalOwnershipReconciliation = value },
    refreshAccountSnapshot: accountSnapshots.refreshAccountSnapshot,
    publishAccountSnapshot: accountSnapshots.publishAccountSnapshot,
    publishOpenOrdersSnapshot: accountSnapshots.publishOpenOrdersSnapshot,
    logger: startup.logger,
  })
  const handleUserDataStatusTransition = createUserDataStatusHandler({
    state: userDataState,
    isStopped: () => userDataState.stopped || userDataState.shutdownRequested,
    eventPublisher: startup.eventPublisher,
    brokerName: startup.brokerName,
    logger: startup.logger,
    tradingEnabled: startup.tradingEnabled,
    startUserDataRecovery,
    cancelOwnedBuysAfterAccountingFailure: accountSnapshots.cancelOwnedBuysAfterAccountingFailure,
    resumeDeferredStrategyEvaluations: accountSnapshots.resumeDeferredStrategyEvaluations,
    onUserDataStatus: startup.onUserDataStatus,
  })
  const handleUserDataStatus = (status = {}) => handleHarvesterUserDataStatus({
    status,
    userDataState,
    now: startup.now,
    getLastReportedUserDataReady: () => resources.lastReportedUserDataReady,
    setLastReportedUserDataReady: (value) => { resources.lastReportedUserDataReady = value },
    handleUserDataStatusTransition,
    eventPublisher: startup.eventPublisher,
    brokerName: startup.brokerName,
    eventNames: HARVESTER_EVENT_NAMES,
    mapUserDataReadinessChangedData,
    publishLifecycleEvent,
  })
  return { startUserDataRecovery,
handleUserDataStatus }
}

function createHarvesterMarketDataFreshness({ startup } = {}) {
  return {
    isMarketPriceFresh: (marketPrice) => isHarvesterMarketPriceFresh({
      marketPrice,
      isMarketDataFresh,
      now: startup.now,
    }),
    isMarketBookFresh: (marketBook) => isHarvesterMarketBookFresh({
      marketBook,
      isMarketDataFresh,
      now: startup.now,
    }),
  }
}

function createLegacyPositionReducerRuntimeOptions({ startup } = {}) {
  return {
    legacyPositionReducerPairs: startup.legacyPositionReducerPairs,
    legacyPositionReducerLogger: startup.legacyPositionReducerLogger,
    debugLprSellOrder: true,
    promoteLprSellOrderTraceToWarn: startup.promoteLprSellOrderTraceToWarn === true,
  }
}

function createOperationalStateRuntimeOptions({ startup } = {}) {
  return {
    onOperationalStateSubmissionIntent: startup.onOperationalStateSubmissionIntent,
    onOperationalStateSubmissionOutcome: startup.onOperationalStateSubmissionOutcome,
    requireOperationalStateSubmissionDurability: Boolean(startup.operationalStateStore),
    requireOperationalStateCancellationDurability: Boolean(startup.operationalStateStore),
    onOperationalStateCancellationIntent: startup.onOperationalStateCancellationIntent,
    onOperationalStateCancellationOutcome: startup.onOperationalStateCancellationOutcome,
    onOperationalStateStrategyMarketPaused: startup.onOperationalStateStrategyMarketPaused,
  }
}

function createAggressiveRuntimeOptions({ portfolio } = {}) {
  return {
    aggressivePairs: GC_AGGRESSIVE_CONFIG.enabled === true ? GC_AGGRESSIVE_CONFIG.pairs : {},
    aggressiveAcceptanceComplete: GC_AGGRESSIVE_RUNTIME_ACCEPTANCE_COMPLETE,
    getAggressiveGridState: portfolio.getAggressiveGridState,
    transitionAggressiveGridState: portfolio.transitionAggressiveGridState,
    getAggressiveInventoryBasisLedger: portfolio.getAggressiveInventoryBasisLedger,
  }
}

function createHarvesterTradingEngineOptions({ startup,
portfolio,
resources,
freshness } = {}) {
  return {
      createHarvesterTradingEngine: createHarvesterTradingEngineFactory,
      broker: resources.broker,
      now: startup.now,
      conservativeStrategyPolicy,
      eventPublisher: startup.eventPublisher,
      appConfig: startup.appConfig,
      gridPairs: startup.gridPairs,
      getPortfolio: portfolio.getPortfolio,
      getRecoveryLedger: portfolio.getRecoveryLedger,
      getMarketMetadata: portfolio.getMarketMetadata,
      getAccountSnapshot: portfolio.getAccountSnapshot,
      refreshAccountSnapshot: startup.accountSnapshotManagerRef.current.refreshAccountSnapshot,
      getLegacyPositionReducerSellPlan: startup.evaluateLegacyPositionReducerTransition?.getSellPlan,
      getAdditionalTrackedBaseQuantity: portfolio.getAdditionalTrackedBaseQuantity,
      getAdditionalTrackedQuoteCashFlow: portfolio.getAdditionalTrackedQuoteCashFlow,
      ...createLegacyPositionReducerRuntimeOptions({ startup }),
      ...createAggressiveRuntimeOptions({ portfolio }),
      volatilityPairs: startup.pairs,
      volatilityLogger: startup.logger,
      legacyPositionReducerWorkflow: portfolio.legacyPositionReducerWorkflow,
      legacyPositionReducerStopWorkflow: startup.legacyPositionReducerStopWorkflow,
      evaluateLegacyPositionReducerTransition: startup.evaluateLegacyPositionReducerTransition,
      getLegacyPositionReducerMarketMetadata: portfolio.getLegacyPositionReducerMarketMetadata,
      updateTradingAccounting: portfolio.updateTradingAccounting,
      updateAggressiveTradingAccounting: portfolio.updateAggressiveTradingAccounting,
      createAggressiveStopWorkflow,
      resolveAggressiveSellFillAllocations,
      createLatestTransitionEvaluator,
      gridRuntimes: startup.gridRuntimes,
      strategySubmissionPolicies: {
        [StrategyId.LEGACY_POSITION_REDUCER]: createLegacyPositionReducerSubmissionPolicy(),
        [StrategyId.GRID]: createGridSubmissionPolicy(),
      },
      createLegacyPositionReducerActionAuthorizer,
      createLegacyPositionReducerOrderSubmitter,
      handleStrategyOrderStatus: handleLegacyPositionReducerOrderStatus,
      reconcileAggressiveGridBuyOrderTerminal: portfolio.reconcileAggressiveGridBuyOrderTerminal,
      reconcileAggressiveGridSellOrderTerminal: portfolio.reconcileAggressiveGridSellOrderTerminal,
      updateLegacyPositionReducerAccounting: portfolio.legacyPositionReducerWorkflow.applyBuyFill,
      completeRecoveryCycle: portfolio.completeRecoveryCycle,
      userDataState: resources.userDataState,
      accountSnapshotManagerRef: startup.accountSnapshotManagerRef,
      candleHistoryService: resources.candleHistoryService,
      ...createOperationalStateRuntimeOptions({ startup }),
      onSafetyBlockerRaised: startup.onSafetyBlockerRaised,
      logger: startup.logger,
      recoveredState: portfolio.recoveredState,
      sharedAccountState: portfolio.accountRuntime.state,
      isMarketPriceFresh: freshness.isMarketPriceFresh,
      isMarketBookFresh: freshness.isMarketBookFresh,
  }
}

function createHarvesterTradingEngineActivator({ startup,
  portfolio,
  resources,
  freshness } = {}) {
  return async () => {
    startup.evaluateLegacyPositionReducerTransition?.setMarketPriceFreshness?.(freshness.isMarketPriceFresh)
    resources.tradingEngine = createHarvesterTradingEngine(
      createHarvesterTradingEngineOptions({
        startup,
        portfolio,
        resources,
        freshness,
      }),
    )
    const gridRuntimeComposition = createGridRuntimeComposition({
      startup,
      resources,
      engine: resources.tradingEngine,
    })
    gridRuntimeComposition.restoreOwnedOrders()
    await gridRuntimeComposition.reconcileRestoredOrders()
    portfolio.processMarketPrice = resources.tradingEngine.processMarketPrice
    portfolio.processMarketBook = resources.tradingEngine.processBookTicker
  }
}

function resolveGridMarketReadiness({ startup, symbol, marketMetadata } = {}) {
  const strategy = startup.appConfig?.strategies?.[StrategyId.GRID]
  const pairConfig = startup.gridPairs?.[symbol]
  if (strategy?.enabled === false || pairConfig?.enabled !== true) {
    return undefined
  }
  return validateGridMarketTradingReadiness({
    symbol,
    pairConfig,
    marketMetadata,
  })
}

function resolveConservativeMarketReadiness({ startup, symbol, marketMetadata } = {}) {
  const strategy = startup.appConfig?.strategies?.[StrategyId.COIN_GRABBER]
  const pairConfig = strategy?.pairs?.[symbol]
  if (strategy?.enabled === false || pairConfig?.enabled !== true) {
    return undefined
  }
  return validateMarketTradingReadiness({
    symbol,
    pairConfig,
    marketMetadata,
  })
}

function resolveLegacyPositionReducerMarketReadiness({ startup, symbol, marketMetadata } = {}) {
  const strategy = startup.appConfig?.strategies?.[StrategyId.LEGACY_POSITION_REDUCER]
  const pairConfig = startup.legacyPositionReducerPairs?.[symbol]
  if (strategy?.enabled === false || !pairConfig || pairConfig.enabled === false) {
    return undefined
  }
  return validateMarketTradingReadiness({
    symbol,
    pairConfig,
    marketMetadata,
  })
}

function validateConfiguredMarketReadiness({ startup, symbol, marketMetadata } = {}) {
  const gridMetadata = resolveGridMarketReadiness({
    startup,
    symbol,
    marketMetadata,
  })
  const conservativeMetadata = resolveConservativeMarketReadiness({
    startup,
    symbol,
    marketMetadata,
  })
  const legacyMetadata = resolveLegacyPositionReducerMarketReadiness({
    startup,
    symbol,
    marketMetadata,
  })
  const validatedMetadata = [
    gridMetadata,
    conservativeMetadata,
    legacyMetadata,
  ].filter(Boolean)
  if (validatedMetadata.length === 0) {
    throw new TypeError(`No strategy-owned market-readiness validator is registered for enabled market ${symbol}`)
  }

  // A symbol can be owned by more than one strategy. Run every owner's policy
  // against the same raw exchange facts, then retain the union of their
  // strategy-specific metadata (notably Grid's exchange-derived precision).
  return Object.freeze(Object.assign({}, ...validatedMetadata))
}

async function initializeHarvesterMarketMetadata({ startup,
portfolio,
resources } = {}) {
  await loadMarketMetadata({
    broker: resources.broker,
    pairs: startup.pairs,
    validateMarketReadiness: (input) => validateConfiguredMarketReadiness({
      startup,
      ...input,
    }),
    marketMetadata: portfolio.marketMetadata,
    eventPublisher: startup.eventPublisher,
    logger: startup.logger,
  })
  const records = []
  for (const [symbol,
  pairConfig] of Object.entries(startup.legacyPositionReducerPairs ?? {})) {
    const metadata = portfolio.marketMetadata.get(symbol)
    if (!metadata) {
      throw new Error(`Legacy Position Reducer market metadata is unavailable for ${symbol}`)
    }
    portfolio.legacyPositionReducerMarketMetadata.set(symbol,
    validateMarketTradingReadiness({
      symbol,
      pairConfig,
      marketMetadata: metadata,
    }))
    records.push({
      market: metadata.market,
      position: createLegacyPosition({
        invested: String(pairConfig.legacyPosition.invested),
        quantity: String(pairConfig.legacyPosition.quantity),
      }),
      accounting: createLegacyPositionAccounting(),
    })
  }
  const initialized = await portfolio.legacyPositionReducerWorkflow.initializeLegacyPositions({
    records,
  })
  if (initialized?.ok !== true) {
    throw initialized?.errors?.[0] ??
      new Error("Legacy Position Reducer legacy basis initialization was not committed")
  }
}

function createHarvesterPortfolioWorkflow({ startup,
portfolio } = {}) {
  const portfolioWorkflow = createPortfolioWorkflow({
    sharedState: portfolio.accountRuntime.state,
    evaluateStrategy: startup.evaluateStrategy,
    logger: createStrategyLogger({
      logger: startup.logger,
      strategyId: StrategyId.COIN_GRABBER,
    }),
    createPortfolioCapabilities: createStrategyPortfolioCapabilitiesFactory({ startup }),
    onCommissionAsset: startup.onCommissionAsset,
    onOperationalStateExecutionFill: startup.onOperationalStateExecutionFill,
    onOperationalStateRecoveryCycleCompleted: startup.onOperationalStateRecoveryCycleCompleted,
    onOperationalStateRecoveryCycleNotCompleted: startup.onOperationalStateRecoveryCycleNotCompleted,
  })
  assertStrategyPortfolioCapabilities({ portfolioWorkflow })
  return portfolioWorkflow
}

export {
  createHarvesterAccountSnapshotRuntime,
  createHarvesterMarketDataFreshness,
  createHarvesterPortfolioWorkflow,
  createHarvesterTradingEngineActivator,
  createHarvesterUserDataEventRuntime,
  createHarvesterUserDataRecoveryRuntime,
  initializeHarvesterMarketMetadata,
}