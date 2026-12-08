import { isMarketDataFresh, MARKET_DATA_MAX_AGE_MS } from "../domain/market/is-market-data-fresh.js"
import { BROKER_PORT_METHODS } from "../application/ports/broker.port.js"
import { StrategyId } from "../domain/strategies/strategy-ids.js"
import {
  GC_AGGRESSIVE_CONFIG,
  GC_AGGRESSIVE_RUNTIME_ACCEPTANCE_COMPLETE,
} from "../../config/strategies/gc-aggressive.js"
import { createStrategyLogger } from "../application/logging/create-strategy-logger.js"
import { ensureHarvesterMarketDataProviderIdentities } from "./runtime/market-data-provider-identities.js"
import { createHarvesterPortfolioContext } from "./portfolio/create-harvester-portfolio-context.js"
import {
  connectHarvesterRuntimeBroker,
  createHarvesterReadinessInputs,
  createHarvesterRuntimeResources,
  getSafeStartupErrorCode,
} from "./start-harvester/readiness.js"
import { createHarvesterStartupContext, prepareHarvesterStartupState } from "./startup/create-harvester-startup-context.js"
export { createHarvesterStartupContext, prepareHarvesterStartupState }
export { createHarvesterPortfolioContext }
import { makeConservativeTradingEngine } from "../use-cases/strategies/coin-grabber-conservative/trading-engine.js"
import { createCandleHistoryService } from "../use-cases/create-candle-history-service.js"
import { conservativeStrategyPolicy } from "../domain/strategies/conservative/strategy-policy.js"
import { createPortfolioWorkflow } from "../use-cases/create-portfolio-workflow.js"
import { createLegacyPosition, createLegacyPositionAccounting } from "../domain/strategies/recovery-seller/legacy-position.js"
import { validateMarketTradingReadiness } from "../domain/market/validate-market-trading-readiness.js"
import { createAccountIntegritySafetyHalt } from "../use-cases/create-account-integrity-safety-halt.js"
import { cleanupBroker } from "./broker/cleanup-broker.js"
import { createAccountSnapshotManager } from "./account/create-account-snapshot-manager.js"
import { loadMarketMetadata } from "./market/load-market-metadata.js"
import { createUserDataEventHandler } from "./user-data/create-user-data-event-handler.js"
import { createExchangeAccountMonitorObserver } from "./user-data/create-exchange-account-monitor-observer.js"
import { createUserDataObservationHandler } from "./user-data/create-user-data-observation-handler.js"
import { createUserDataStatusHandler } from "./user-data/create-user-data-status-handler.js"
import { createUserDataRecoveryHandler } from "./user-data/create-user-data-recovery-handler.js"
import { createShutdownHandler } from "./shutdown/create-shutdown-handler.js"
import { createAggressiveShutdownParticipant } from "./shutdown/create-aggressive-shutdown-participant.js"
import { createConservativeShutdownParticipant } from "./shutdown/create-conservative-shutdown-participant.js"
import { subscribeToMarketData } from "./subscriptions/subscribe-to-market-data.js"
import { connectBroker } from "./broker/connect-broker.js"
import { subscribeToUserData } from "./user-data/subscribe-to-user-data.js"
import { createStartupExchangeHistorySynchronizer } from "./history/create-startup-exchange-history-synchronizer.js"
import { createHarvesterRuntimeResult } from "./runtime/create-harvester-runtime-result.js"
import { createStartupReadinessBlockedError, runHarvesterStartupReadinessAudit } from "./readiness/startup-readiness-audit.js"
import {
  publishInitialUserDataReadiness,
  startPendingUserDataRecovery,
  throwIfStartupCleanupFailed,
} from "./operational-state/harvester-operational-state-startup.js"
import { synchronizeAccountHistory } from "../use-cases/synchronize-account-history/index.js"
import { recordProcessStopped } from "../use-cases/record-process-stopped.js"
import { HARVESTER_EVENT_NAMES } from "../application/events/event-names.js"
import { mapUserDataReadinessChangedData } from "../application/events/user-data-readiness-event-dto.js"
import { publishLifecycleEvent } from "../application/events/publish-lifecycle-event.js"
import { createHarvesterCandleHistoryService, createHarvesterTradingEngine, createHarvesterUserDataState, drainHarvesterUserDataEvents, getHarvesterOperatorRuntimeSnapshot, getHarvesterAccountSafetyBlocker, handleHarvesterUserDataStatus, isHarvesterMarketBookFresh, isHarvesterMarketPriceFresh, resumeHarvesterDeferredStrategyEvaluations, createHarvesterStop } from "./harvester-runtime-setup.js"

// RS-4/RS-5 offline acceptance is complete. RS is enabled by default; pair-level tradingEnvironment controls eligibility.
const synchronizeStartupExchangeHistory = createStartupExchangeHistorySynchronizer({ synchronizeAccountHistory })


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
      onUserDataEvent: startup.onUserDataEvent,
      listeners: resources.exchangeAccountUpdateListeners,
      logger: startup.logger,
    }),
    getPortfolio: portfolio.getPortfolio,
    getRecoveryLedger: portfolio.getRecoveryLedger,
    updatePortfolio: portfolio.updatePortfolio,
    updateTradingAccounting: portfolio.updateTradingAccounting,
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

function createHarvesterTradingEngineActivator({ startup,
  portfolio,
  resources,
  freshness } = {}) {
  return () => {
    resources.tradingEngine = createHarvesterTradingEngine({
      makeConservativeTradingEngine,
      broker: resources.broker,
      now: startup.now,
      conservativeStrategyPolicy,
      eventPublisher: startup.eventPublisher,
      appConfig: startup.appConfig,
      getPortfolio: portfolio.getPortfolio,
      getRecoveryLedger: portfolio.getRecoveryLedger,
      getMarketMetadata: portfolio.getMarketMetadata,
      getAccountSnapshot: portfolio.getAccountSnapshot,
      getAdditionalTrackedBaseQuantity: portfolio.getAdditionalTrackedBaseQuantity,
      getAdditionalTrackedQuoteCashFlow: portfolio.getAdditionalTrackedQuoteCashFlow,
      recoverySellerPairs: startup.recoverySellerPairs,
      aggressivePairs: GC_AGGRESSIVE_CONFIG.enabled === true ? GC_AGGRESSIVE_CONFIG.pairs : {},
      aggressiveAcceptanceComplete: GC_AGGRESSIVE_RUNTIME_ACCEPTANCE_COMPLETE,
      getAggressiveGridState: portfolio.getAggressiveGridState,
      transitionAggressiveGridState: portfolio.transitionAggressiveGridState,
      getAggressiveInventoryBasisLedger: portfolio.getAggressiveInventoryBasisLedger,
      volatilityPairs: startup.pairs,
      volatilityLogger: startup.logger,
      recoverySellerWorkflow: portfolio.recoverySellerWorkflow,
      recoverySellerStopWorkflow: startup.recoverySellerStopWorkflow,
      evaluateRecoverySellerTransition: startup.evaluateRecoverySellerTransition,
      getRecoverySellerMarketMetadata: portfolio.getRecoverySellerMarketMetadata,
      updateTradingAccounting: portfolio.updateTradingAccounting,
      updateAggressiveTradingAccounting: portfolio.updateAggressiveTradingAccounting,
      reconcileAggressiveGridBuyOrderTerminal: portfolio.reconcileAggressiveGridBuyOrderTerminal,
      reconcileAggressiveGridSellOrderTerminal: portfolio.reconcileAggressiveGridSellOrderTerminal,
      updateRecoverySellerAccounting: portfolio.recoverySellerWorkflow.applyBuyFill,
      completeRecoveryCycle: portfolio.completeRecoveryCycle,
      userDataState: resources.userDataState,
      accountSnapshotManagerRef: startup.accountSnapshotManagerRef,
      candleHistoryService: resources.candleHistoryService,
      onOperationalStateSubmissionIntent: startup.onOperationalStateSubmissionIntent,
      onOperationalStateSubmissionOutcome: startup.onOperationalStateSubmissionOutcome,
      requireOperationalStateSubmissionDurability: Boolean(startup.operationalStateStore),
      onOperationalStateCancellationIntent: startup.onOperationalStateCancellationIntent,
      onOperationalStateCancellationOutcome: startup.onOperationalStateCancellationOutcome,
      onOperationalStateStrategyMarketPaused: startup.onOperationalStateStrategyMarketPaused,
      onSafetyBlockerRaised: startup.onSafetyBlockerRaised,
      logger: startup.logger,
      recoveredState: portfolio.recoveredState,
      sharedAccountState: portfolio.accountRuntime.state,
      isMarketPriceFresh: freshness.isMarketPriceFresh,
      isMarketBookFresh: freshness.isMarketBookFresh,
    })
    portfolio.processMarketPrice = resources.tradingEngine.processMarketPrice
    portfolio.processMarketBook = resources.tradingEngine.processBookTicker
  }
}

async function initializeHarvesterMarketMetadata({ startup, portfolio, resources } = {}) {
  await loadMarketMetadata({
    broker: resources.broker,
    pairs: startup.pairs,
    marketMetadata: portfolio.marketMetadata,
    eventPublisher: startup.eventPublisher,
    logger: startup.logger,
  })
  const records = []
  for (const [symbol, pairConfig] of Object.entries(startup.recoverySellerPairs ?? {})) {
    const metadata = portfolio.marketMetadata.get(symbol)
    if (!metadata) {
      throw new Error(`Recovery Seller market metadata is unavailable for ${symbol}`)
    }
    portfolio.recoverySellerMarketMetadata.set(symbol, validateMarketTradingReadiness({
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
  const initialized = await portfolio.recoverySellerWorkflow.initializeLegacyPositions({
    records,
  })
  if (initialized?.ok !== true) {
    throw initialized?.errors?.[0] ??
      new Error("Recovery Seller legacy basis initialization was not committed")
  }
}

function createHarvesterPortfolioWorkflow({ startup, portfolio } = {}) {
  return createPortfolioWorkflow({
    sharedState: portfolio.accountRuntime.state,
    evaluateStrategy: startup.evaluateStrategy,
    logger: createStrategyLogger({
      logger: startup.logger,
      strategyId: StrategyId.COIN_GRABBER,
    }),
    onCommissionAsset: startup.onCommissionAsset,
    onOperationalStateExecutionFill: startup.onOperationalStateExecutionFill,
    onOperationalStateRecoveryCycleCompleted: startup.onOperationalStateRecoveryCycleCompleted,
    onOperationalStateRecoveryCycleNotCompleted: startup.onOperationalStateRecoveryCycleNotCompleted,
  })
}

async function startHarvesterUserDataServices({
  startup,
  portfolio,
  resources,
  accountSnapshots,
  userDataEvents,
  recoveryRuntime,
} = {}) {
  portfolio.portfolioWorkflow = createHarvesterPortfolioWorkflow({
    startup,
    portfolio,
  })
  const userDataSetup = await subscribeToUserData({
    broker: resources.broker,
    brokerName: startup.brokerName,
    eventPublisher: startup.eventPublisher,
    logger: startup.logger,
    state: resources.userDataState,
    tradingMode: startup.tradingMode,
    tradingEnabled: startup.tradingEnabled,
    enabledSymbols: startup.marketSymbols ?? startup.enabledSymbols,
    onEvent: userDataEvents.handleUserDataEvent,
    onObservation: userDataEvents.handleUserDataObservation,
    onStatus: recoveryRuntime.handleUserDataStatus,
    onSubscriptionEstablished: (subscription) => { resources.userDataSubscription = subscription },
    publishAccountSnapshot: accountSnapshots.publishAccountSnapshot,
    publishOpenOrdersSnapshot: accountSnapshots.publishOpenOrdersSnapshot,
    getAccountReadinessSnapshot: accountSnapshots.getAccountReadinessSnapshot,
    getAccountSnapshot: portfolio.getAccountSnapshot,
    getAccountSafetyBlocker: () => getHarvesterAccountSafetyBlocker({
      userDataState: resources.userDataState,
      recoverySellerStopWorkflow: startup.recoverySellerStopWorkflow,
    }),
    resumeDeferredStrategyEvaluations: accountSnapshots.resumeDeferredStrategyEvaluations,
    deferTradingActivation: startup.tradingEnabled === true,
  })
  if (startup.tradingEnabled === true) {
    resources.userDataSubscription = userDataSetup.subscription
    resources.activateTrading = userDataSetup.activateTrading
  } else {
    resources.userDataSubscription = userDataSetup
  }
  resources.lastReportedUserDataReady = resources.userDataState.ready
  publishInitialUserDataReadiness({
    lastReportedUserDataReady: resources.lastReportedUserDataReady,
    eventPublisher: startup.eventPublisher,
    brokerName: startup.brokerName,
    userDataState: resources.userDataState,
  })
}

async function startHarvesterPreflightServices({ startup,
  portfolio,
  resources,
  accountSnapshots,
  userDataEvents,
  recoveryRuntime,
  activateTradingEngine } = {}) {
  try {
    await initializeHarvesterMarketMetadata({
      startup,
      portfolio,
      resources,
    })
    await synchronizeStartupExchangeHistory({
      startup,
      portfolio,
      resources,
    })
    activateTradingEngine()
    await startup.operatorControlLifecycle.start({
      engine: resources.tradingEngine,
      eventPublisher: startup.eventPublisher,
      getRuntimeSnapshot: accountSnapshots.getOperatorRuntimeSnapshot,
      getPortfolio: portfolio.getPortfolio,
      getRecoveryLedger: portfolio.getRecoveryLedger,
      getAccountSnapshot: portfolio.getAccountSnapshot,
      getOpenOrders: () => resources.broker.getOpenOrders(),
      recoverySellerStopWorkflow: startup.recoverySellerStopWorkflow,
    })
    await startHarvesterUserDataServices({
      startup,
      portfolio,
      resources,
      accountSnapshots,
      userDataEvents,
      recoveryRuntime,
    })
  } catch (error) {
    try {
      await runHarvesterStartupReadinessAudit({
        startup,
        resources,
        accountSnapshots,
        startupFailure: {
          component: "PREFLIGHT",
          code: error?.code ?? "HARVESTER_PREFLIGHT_FAILED",
        },
      })
    } catch (diagnosticError) {
      startup.logger.error?.({
        message: "[HEALTH] Startup readiness diagnostics failed; original startup error is preserved",
        errorName: diagnosticError?.name,
        errorCode: diagnosticError?.code,
      })
    }
    throw error
  }
}

async function subscribeHarvesterMarketData({ startup, portfolio, resources, marketDataPairs, freshness } = {}) {
  const pairs = resolveStrategyMarketDataPairs({
    pairs: marketDataPairs,
    strategyPolicy: conservativeStrategyPolicy,
    executionRoutes: startup.executionRoutes,
    hasUnownedOpenOrdersForSymbol: startup.accountSnapshotManagerRef.current.hasUnownedOpenOrdersForSymbol,
    logger: startup.logger,
  })
  await subscribeToMarketData({
    broker: resources.broker,
    providerInstanceId: startup.marketDataProviderInstanceId ?? startup.providerIdentity?.providerInstanceId,
    brokerName: startup.brokerName,
    eventPublisher: startup.eventPublisher,
    logger: startup.logger,
    tradingEnabled: startup.tradingEnabled,
    pairs,
    settings: startup.settings,
    processMarketPrice: portfolio.processMarketPrice,
    processMarketBook: (...args) => portfolio.processMarketBook(...args),
    isMarketPriceFresh: freshness.isMarketPriceFresh,
    now: startup.now,
    isStopped: () => resources.userDataState.marketIntakeStopped === true,
    onMarketPriceError: startup.onMarketPriceError,
    getMarketDataBroker: startup.getMarketDataBroker,
    marketDataSources: startup.marketDataSources,
    marketDataProviderTypes: startup.marketDataProviderTypes,
    marketDataProviderIdentities: startup.marketDataProviderIdentities,
    marketDataEnvironment: startup.tradingMode,
    subscriptions: resources.subscriptions,
    bookSubscriptions: resources.bookSubscriptions,
    marketPriceIntake: resources.marketPriceIntake,
  })
}

function getHarvesterMarketDataPairs({ startup } = {}) {
  if (startup.marketDataSymbols === undefined) {
    return startup.pairs
  }
  return Object.fromEntries(Object.entries(startup.pairs)
    .filter(([symbol]) => startup.marketDataSymbols.includes(symbol)))
}

async function reportHarvesterStartupFailure({ startup, resources, accountSnapshots, startupError, component, fallbackCode } = {}) {
  try {
    await runHarvesterStartupReadinessAudit({
      startup,
      resources,
      accountSnapshots,
      startupFailure: {
        component,
        code: getSafeStartupErrorCode({ error: startupError,
fallbackCode }),
      },
    })
  } catch (diagnosticError) {
    const {logger} = startup
    const writer = logger?.system ?? logger?.error ?? logger?.info
    writer?.call(logger, {
      message: "[HEALTH] Startup readiness diagnostics could not complete after the original startup failure.",
      component: "harvester-startup-readiness",
      startupComponent: component,
      startupErrorCode: getSafeStartupErrorCode({ error: startupError,
fallbackCode }),
      diagnosticErrorCode: getSafeStartupErrorCode({
        error: diagnosticError,
        fallbackCode: "READINESS_DIAGNOSTIC_FAILED",
      }),
    })
  }
}

async function startHarvesterCandleHistory({ resources, marketDataPairs } = {}) {
  await resources.candleHistoryService.start({
    pairs: marketDataPairs,
    subscriptions: resources.subscriptions,
  })
}

async function activateHarvesterTrading({ startup, resources, report } = {}) {
  if (startup.tradingEnabled !== true) {
    return
  }
  if (report.runtimeBlockers.length > 0) {
    throw createStartupReadinessBlockedError({ report })
  }
  if (typeof resources.activateTrading !== "function") {
    throw createStartupReadinessBlockedError({
      report,
      blockers: ["TRADING_ACTIVATION_UNAVAILABLE"],
    })
  }
  await resources.activateTrading()
  resources.lastReportedUserDataReady = resources.userDataState.ready
  publishInitialUserDataReadiness({
    lastReportedUserDataReady: resources.lastReportedUserDataReady,
    eventPublisher: startup.eventPublisher,
    brokerName: startup.brokerName,
    userDataState: resources.userDataState,
  })
}

async function startHarvesterMarketServices({ startup, portfolio, resources, freshness, accountSnapshots } = {}) {
  const marketDataPairs = getHarvesterMarketDataPairs({ startup })
  try {
    await subscribeHarvesterMarketData({
      startup,
      portfolio,
      resources,
      marketDataPairs,
      freshness,
    })
  } catch (startupError) {
    await reportHarvesterStartupFailure({
      startup,
      resources,
      accountSnapshots,
      startupError,
      component: "MARKET_DATA",
      fallbackCode: "MARKET_DATA_SUBSCRIPTION_FAILED",
    })
    throw startupError
  }
  try {
    await startHarvesterCandleHistory({ resources,
marketDataPairs })
  } catch (startupError) {
    await reportHarvesterStartupFailure({
      startup,
      resources,
      accountSnapshots,
      startupError,
      component: "CANDLE_HISTORY",
      fallbackCode: "CANDLE_HISTORY_STARTUP_FAILED",
    })
    throw startupError
  }
  const report = await runHarvesterStartupReadinessAudit({
    startup,
    resources,
    accountSnapshots,
  })
  await activateHarvesterTrading({ startup,
resources,
report })
}

async function unsubscribeMarketDataEntries(entries) {
  const errors = []
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index]
    const unsubscribe = typeof entry === "function" ? entry : entry?.unsubscribe
    if (typeof unsubscribe !== "function") {
      errors.push(new TypeError("Market-data subscription must expose unsubscribe()"))
      continue
    }
    try {
      await unsubscribe.call(entry)
      entries.splice(index, 1)
    } catch (error) {
      errors.push(error)
    }
  }
  return errors
}

async function stopHarvesterMarketDataSubscriptions({ resources } = {}) {
  resources.userDataState.marketIntakeStopped = true
  const bookErrors = await unsubscribeMarketDataEntries(resources.bookSubscriptions)
  const marketErrors = await unsubscribeMarketDataEntries(resources.subscriptions)
  return [...bookErrors, ...marketErrors]
}

function createHarvesterMarketDataLifecycleStarter({ state, startServices }) {
  return async function start() {
    if (state.stopped) {
      throw new Error("Harvester market-data lifecycle has already stopped")
    }
    if (state.started) {
      return {
        ok: true,
        started: true,
      }
    }
    if (!state.startPromise) {
      state.startPromise = (async () => {
        await startServices()
        state.started = true
        return {
        ok: true,
        started: true,
      }
      })()
    }
    try {
      return await state.startPromise
    } catch (error) {
      state.startPromise = undefined
      throw error
    }
  }
}

function createHarvesterMarketDataLifecycleStopper({ state, resources }) {
  return async function stop() {
    if (state.stopped) {
      return {
        ok: true,
        stopped: true,
      }
    }
    if (state.stopPromise) {
      return state.stopPromise
    }
    state.stopPromise = (async () => {
      if (state.startPromise) {
        try {
          await state.startPromise
        } catch {
          // A failed start may still have registered partial subscriptions.
        }
      }
      const errors = await stopHarvesterMarketDataSubscriptions({ resources })
      if (errors.length > 0) {
        state.stopPromise = undefined
        return {
          ok: false,
          errors,
        }
      }
      state.stopped = true
      return {
        ok: true,
        stopped: true,
      }
    })()
    return state.stopPromise
  }
}

function createHarvesterMarketDataLifecycle({ startup, portfolio, resources, freshness, accountSnapshots } = {}) {
  const state = {
    startPromise: undefined,
    stopPromise: undefined,
    started: false,
    stopped: false,
  }
  const start = createHarvesterMarketDataLifecycleStarter({
    state,
    startServices: () => startHarvesterMarketServices({
      startup,
      portfolio,
      resources,
      freshness,
      accountSnapshots,
    }),
  })
  const stop = createHarvesterMarketDataLifecycleStopper({
    state,
    resources,
  })
  return Object.freeze({
    start,
    stop,
    markStopped: () => {
      state.stopped = true
    },
  })
}

async function cleanupFailedHarvesterStartup({ error,
  startup,
  resources } = {}) {
  startup.logger.error?.({
    message: "Broker startup step failed",
    errorName: error?.name,
    errorMessage: error?.message ?? String(error),
    errorStack: error?.stack,
  })
  await resources.userDataState.eventQueue
  const operatorCleanupErrors = []
  try {
    await startup.operatorControlLifecycle.stop()
  } catch (cleanupError) {
    operatorCleanupErrors.push(cleanupError)
  }
  const brokerCleanupErrors = await cleanupBroker({
    broker: resources.broker,
    brokerName: startup.brokerName,
    eventPublisher: startup.eventPublisher,
    subscriptions: resources.subscriptions,
    bookSubscriptions: resources.bookSubscriptions,
    userDataSubscription: resources.userDataSubscription,
  })
  const cleanupErrors = [...operatorCleanupErrors, ...brokerCleanupErrors]
  throwIfStartupCleanupFailed({ error,
cleanupErrors })
  if (error !== null && typeof error === "object") {
    try {
      Object.defineProperty(error, "startupCleanupConfirmed", {
        value: true,
        configurable: true,
      })
    } catch {
      // Preserve the original startup error if it cannot carry cleanup metadata.
    }
  }
  throw error
}

async function startHarvesterServices({
  startup,
  portfolio,
  resources,
  accountSnapshots,
  userDataEvents,
  recoveryRuntime,
  activateTradingEngine,
  marketDataLifecycle,
} = {}) {
  try {
    await startHarvesterPreflightServices({
      startup,
      portfolio,
      resources,
      accountSnapshots,
      userDataEvents,
      recoveryRuntime,
      activateTradingEngine,
    })
    if (!startup.deferMarketDataStart) {
      await marketDataLifecycle.start()
    }
  } catch (error) {
    await cleanupFailedHarvesterStartup({
      error,
      startup,
      resources,
    })
  }
}

function getConservativeShutdownBlockers(userDataState) {
  const blockers = []
  if (userDataState.accountingFailed === true) {
    blockers.push("ACCOUNTING_FAILED")
  }
  if (userDataState.requiresReconciliation === true) {
    blockers.push("USER_DATA_RECONCILIATION_REQUIRED")
  }
  if (userDataState.streamUnsafe === true) {
    blockers.push("USER_DATA_STREAM_UNSAFE")
  }
  if (userDataState.pendingRecovery === true) {
    blockers.push("USER_DATA_RECOVERY_PENDING")
  }
  if (userDataState.safetyHaltRequired === true) {
    blockers.push("SAFETY_HALT_REQUIRED")
  }
  if (userDataState.retryableRecoveryFailure) {
    blockers.push("RETRYABLE_RECOVERY_FAILURE_PENDING")
  }
  return blockers
}

function createHarvesterStrategyShutdownParticipants({
  startup,
  resources,
  userDataEvents,
} = {}) {
  const aggressivePairs = GC_AGGRESSIVE_CONFIG.enabled === true
    ? GC_AGGRESSIVE_CONFIG.pairs
    : {}
  return [
    ...(startup.strategyShutdownParticipants ?? []),
    ...(startup.tradingEnabled && Object.keys(aggressivePairs).length > 0
      ? [createAggressiveShutdownParticipant({
        engine: resources.tradingEngine,
        symbols: Object.keys(aggressivePairs),
        drainUserDataEvents: userDataEvents.drainUserDataEvents,
      })]
      : []),
    ...(startup.tradingEnabled
      ? [createConservativeShutdownParticipant({
        engine: resources.tradingEngine,
        eventPublisher: startup.eventPublisher,
        drainUserDataEvents: userDataEvents.drainUserDataEvents,
        getShutdownBlockers: () => getConservativeShutdownBlockers(resources.userDataState),
        logger: startup.logger,
      })]
      : []),
  ]
}

function createHarvesterRuntimeStop({
  startup,
  resources,
  accountSnapshots,
  userDataEvents,
  marketDataLifecycle,
} = {}) {
  const strategyShutdownParticipants = createHarvesterStrategyShutdownParticipants({
    startup,
    resources,
    userDataEvents,
  })
  const stopRuntime = createShutdownHandler({
    state: resources.userDataState,
    strategyShutdownParticipants,
    logger: startup.logger,
    tradingEnabled: startup.tradingEnabled,
    getTradingEngine: () => resources.tradingEngine,
    subscriptions: resources.subscriptions,
    bookSubscriptions: resources.bookSubscriptions,
    marketPriceIntake: resources.marketPriceIntake,
    getUserDataSubscription: () => resources.userDataSubscription,
    broker: resources.broker,
    brokerName: startup.brokerName,
    eventPublisher: startup.eventPublisher,
    publishAccountSnapshot: accountSnapshots.publishAccountSnapshot,
    publishClosingOpenOrdersSnapshot: accountSnapshots.publishClosingOpenOrdersSnapshot,
    now: () => globalThis.performance.now(),
    runtimeSessionId: startup.runtimeSessionId,
  })
  const stopRuntimeAndMarkMarketDataStopped = async (...args) => {
    const runtimeResult = await stopRuntime(...args)
    if (runtimeResult?.ok !== true || runtimeResult.status !== "STOPPED") {
      throw new Error("Runtime shutdown did not return an explicit STOPPED confirmation")
    }
    marketDataLifecycle.markStopped()
    return runtimeResult
  }
  return createHarvesterStop({
    userDataState: resources.userDataState,
    logger: startup.logger,
    runtimeSessionId: startup.runtimeSessionId,
    operatorControlLifecycle: startup.operatorControlLifecycle,
    stopRuntime: stopRuntimeAndMarkMarketDataStopped,
    operationalStateStore: startup.operationalStateStore,
    recordProcessStopped,
  })
}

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
