import { StrategyId } from "../../shared/domain/strategy-ids.js"
import { conservativeStrategyPolicy } from "../../strategies/coin-grabber/conservative/index.js"
import { createStartupExchangeHistorySynchronizer } from "../history/create-startup-exchange-history-synchronizer.js"
import { subscribeToMarketData } from "../subscriptions/subscribe-to-market-data.js"
import { subscribeToUserData } from "../user-data/subscribe-to-user-data.js"
import { createStartupReadinessBlockedError,
runHarvesterStartupReadinessAudit } from "../readiness/startup-readiness-audit.js"
import { publishInitialUserDataReadiness } from "../operational-state/startup.js"
import { getHarvesterAccountSafetyBlocker } from "../harvester-runtime-setup.js"
import { getSafeStartupErrorCode } from "./readiness.js"
import { createHarvesterPortfolioWorkflow,
initializeHarvesterMarketMetadata } from "../start-harvester-runtime-contexts.js"

const synchronizeStartupExchangeHistory = createStartupExchangeHistorySynchronizer()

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
  publishInitialUserDataReadiness({
    lastReportedUserDataReady: resources.lastReportedUserDataReady,
    setLastReportedUserDataReady: (ready) => {
      resources.lastReportedUserDataReady = ready
    },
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
    await activateTradingEngine()
    await startup.operatorControlLifecycle.start({
      engine: resources.tradingEngine,
      eventPublisher: startup.eventPublisher,
      getRuntimeSnapshot: accountSnapshots.getOperatorRuntimeSnapshot,
      getPortfolio: portfolio.getPortfolio,
      getRecoveryLedger: portfolio.getRecoveryLedger,
      getAccountSnapshot: portfolio.getAccountSnapshot,
      getOpenOrders: () => resources.broker.getOpenOrders(),
      legacyPositionReducerStopWorkflow: startup.legacyPositionReducerStopWorkflow,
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
      startup.logger?.error?.({
        message: "[HEALTH] Startup readiness diagnostics failed; original startup error is preserved",
        errorName: diagnosticError?.name,
        errorCode: diagnosticError?.code,
      })
    }
    throw error
  }
}


function createGridDispatchDecision({
  outcome,
  reasonCode,
  explanation,
} = {}) {
  return {
    decision: {
      outcome,
      action: "NO_ACTION",
      reasonCode,
      explanation,
    },
  }
}

function createGridEngineTraceDetails(engineResult) {
  const decision = engineResult?.data?.decision
  return {
    sharedEngineResultOk: engineResult?.ok === true,
    sharedEngineReasonCode: decision?.reasonCode,
    sharedEngineAction: decision?.action,
    sharedEngineReason: decision?.explanation,
  }
}

function createGridDispatchTraceRecord({
  startup,
  input,
  resources,
  engineResult,
  stage,
  outcome,
  reasonCode,
  explanation,
} = {}) {
  return {
    message: `GRID_ORDER_TRACE ${stage}`,
    symbol: input.symbol,
    currentPrice: input.priceEvent?.price,
    marketPriceTimestamp: input.priceEvent?.timestamp,
    marketEventId: input.priceEvent?.eventId,
    tradingEnabled: startup.tradingEnabled === true,
    userDataReady: resources.userDataState.ready === true,
    ...createGridEngineTraceDetails(engineResult),
    outcome,
    reasonCode,
    REASON: explanation ? `REASON: ${explanation}` : undefined,
  }
}

function traceGridDispatch(options = {}) {
  options.startup.gridOrderTraceLogger?.debug?.(
    createGridDispatchTraceRecord(options),
  )
}

function resolveGridMarketPriceBlocker({ input, gridRuntime, startup, resources, engineResult } = {}) {
  let blocker
  if (!gridRuntime) {
    blocker = {
      outcome: "BLOCKED",
      reasonCode: "GRID_RUNTIME_NOT_AVAILABLE",
      explanation: "Grid has an enabled execution route, but its runtime was not composed for this market.",
    }
  } else if (startup.tradingEnabled !== true) {
    blocker = {
      outcome: "SKIPPED",
      reasonCode: "GRID_TRADING_DISABLED",
      explanation: "Grid did not observe the market price because trading is disabled for this process.",
    }
  } else if (resources.userDataState.ready !== true) {
    blocker = {
      outcome: "WAIT",
      reasonCode: "GRID_USER_DATA_NOT_READY",
      explanation: "Grid received the market event before account user-data readiness opened; no order action was attempted.",
    }
  }
  if (!blocker) {
    return undefined
  }
  traceGridDispatch({
    startup,
    input,
    resources,
    engineResult,
    stage: "market_price.dispatch.output",
    ...blocker,
  })
  return createGridDispatchDecision(blocker)
}

function createMissingGridDispatchDecision({ input, startup, resources, engineResult }) {
  const explanation = "Grid runtime returned without reporting the outcome of its market-price observation."
  traceGridDispatch({
    startup,
    input,
    resources,
    engineResult,
    stage: "market_price.dispatch.output",
    outcome: "BLOCKED",
    reasonCode: "GRID_RUNTIME_DECISION_NOT_REPORTED",
    explanation,
  })
  return createGridDispatchDecision({
    outcome: "BLOCKED",
    reasonCode: "GRID_RUNTIME_DECISION_NOT_REPORTED",
    explanation,
  })
}

function handleGridMarketPriceDispatchFailure({ error, input, startup, resources, engineResult }) {
  traceGridDispatch({
    startup,
    input,
    resources,
    engineResult,
    stage: "market_price.dispatch.failure",
    outcome: "FAILED",
    reasonCode: error?.code ?? "GRID_MARKET_PRICE_DISPATCH_FAILED",
    explanation: error?.message ?? "Grid market-price dispatch failed without an error message.",
  })
  startup.logger?.error?.({
    message: "Grid price observer failed",
    strategyId: StrategyId.GRID,
    symbol: input.symbol,
    reasonCode: "GRID_PRICE_OBSERVER_FAILED",
    reason: "Grid could not complete its market-price observation; no successful strategy decision was recorded.",
    error,
  })
  return createGridDispatchDecision({
    outcome: "FAILED",
    reasonCode: "GRID_PRICE_OBSERVER_FAILED",
    explanation: "Grid could not complete its market-price observation; inspect the associated runtime error.",
  })
}

async function dispatchGridMarketPrice({ input, gridRuntime, startup, resources, engineResult } = {}) {
  traceGridDispatch({
    startup,
    input,
    resources,
    engineResult,
    stage: "market_price.dispatch.input",
    outcome: "DISPATCHING",
    reasonCode: "GRID_MARKET_PRICE_DISPATCHED",
    explanation: "Grid dispatches the exact accepted market price after the shared engine processes the event and account user-data readiness is open.",
  })
  try {
    const result = await gridRuntime.observePrice({
      currentPrice: input.priceEvent?.price,
      marketPriceTimestamp: input.priceEvent?.timestamp,
      marketEventId: input.priceEvent?.eventId,
    })
    if (!result?.decision) {
      return createMissingGridDispatchDecision({
        input,
        startup,
        resources,
        engineResult,
      })
    }
    traceGridDispatch({
      startup,
      input,
      resources,
      engineResult,
      stage: "market_price.dispatch.output",
      outcome: result.decision.outcome,
      reasonCode: result.decision.reasonCode,
      explanation: result.decision.explanation,
    })
    return result
  } catch (error) {
    return handleGridMarketPriceDispatchFailure({
      error,
      input,
      startup,
      resources,
      engineResult,
    })
  }
}

async function observeGridMarketPrice({
  input,
  gridRuntime,
  startup,
  resources,
  engineResult,
} = {}) {
  const blocker = resolveGridMarketPriceBlocker({
    input,
    gridRuntime,
    startup,
    resources,
    engineResult,
  })
  if (blocker) {
    return blocker
  }
  return dispatchGridMarketPrice({
    input,
    gridRuntime,
    startup,
    resources,
    engineResult,
  })
}

/**
 * Process a market-price event through the shared engine and then the owning Grid runtime.
 * Preserve the broker's exact decimal string at the Grid boundary.
 * @param {object} options Market-price processing dependencies.
 * @returns {Promise<object>} Shared engine processing result.
 */
export async function processHarvesterMarketPrice({
  input = {},
  portfolio,
  startup,
  resources,
} = {}) {
  const engineResult = await portfolio.processMarketPrice(input)
  const gridRuntime = startup.gridRuntimes?.get(input.symbol)
  const hasGridRoute = startup.executionRoutes?.some((route) =>
    route.symbol === input.symbol && route.strategyId === StrategyId.GRID) === true
  if (!gridRuntime && !hasGridRoute) {
    return engineResult
  }
  const gridResult = await observeGridMarketPrice({
    input,
    gridRuntime,
    startup,
    resources,
    engineResult,
  })
  startup.logger?.debug?.({
    message: "Grid market-price decision completed",
    strategyId: StrategyId.GRID,
    symbol: input.symbol,
    ...gridResult.decision,
  })
  return {
    ...engineResult,
    data: {
      ...(engineResult?.data ?? {}),
      grid: gridResult,
    },
  }
}

async function subscribeHarvesterMarketData({ startup,
portfolio,
resources,
marketDataPairs,
freshness } = {}) {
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
    processMarketPrice: async (input = {}) => {
      return processHarvesterMarketPrice({
        input,
        portfolio,
        startup,
        resources,
      })
    },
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
    executionRoutes: startup.executionRoutes,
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

async function reportHarvesterStartupFailure({ startup,
resources,
accountSnapshots,
startupError,
component,
fallbackCode } = {}) {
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
    writer?.call(logger,
    {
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

async function startHarvesterCandleHistory({ resources,
marketDataPairs } = {}) {
  await resources.candleHistoryService.start({
    pairs: marketDataPairs,
    subscriptions: resources.subscriptions,
  })
}

async function activateHarvesterTrading({ startup,
resources,
report } = {}) {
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
  publishInitialUserDataReadiness({
    lastReportedUserDataReady: resources.lastReportedUserDataReady,
    setLastReportedUserDataReady: (ready) => {
      resources.lastReportedUserDataReady = ready
    },
    eventPublisher: startup.eventPublisher,
    brokerName: startup.brokerName,
    userDataState: resources.userDataState,
  })
}

async function startHarvesterMarketServices({ startup,
portfolio,
resources,
freshness,
accountSnapshots } = {}) {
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

function resolveStrategyMarketDataPairs({
  pairs,
  strategyPolicy,
  executionRoutes = [],
  hasUnownedOpenOrdersForSymbol,
  logger,
} = {}) {
  const marketDataSubscriptionSymbols = new Set([
    ...strategyPolicy.getMarketDataSubscriptionSymbols({
      pairs,
      hasUnownedOpenOrdersForSymbol,
    }),
    ...executionRoutes
      .filter((route) => [StrategyId.LEGACY_POSITION_REDUCER, StrategyId.GRID].includes(route.strategyId))
      .map((route) => route.symbol),
  ])
  const strategyIdsBySymbol = new Map()
  for (const route of executionRoutes) {
    const strategyIds = strategyIdsBySymbol.get(route.symbol) ?? new Set()
    strategyIds.add(route.strategyId)
    strategyIdsBySymbol.set(route.symbol,
    strategyIds)
  }
  const strategyBlockedMarketSymbols = Object.entries(pairs)
    .filter(([symbol,
    pairConfig]) => pairConfig.enabled === true && !marketDataSubscriptionSymbols.has(symbol))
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
export {
  activateHarvesterTrading,
  reportHarvesterStartupFailure,
  getHarvesterMarketDataPairs,
  resolveStrategyMarketDataPairs,
  startHarvesterMarketServices,
  startHarvesterPreflightServices,
  startHarvesterUserDataServices,
}