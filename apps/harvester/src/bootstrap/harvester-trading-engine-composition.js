function createRecoveredTradingEngineState(recoveredState) {
  const state = {
    journalFills: recoveredState.journalFills,
    pausedMarkets: recoveredState.pausedMarkets,
    durablePausedMarkets: recoveredState.durablePausedMarkets,
    recoveryManagedPausedMarkets: recoveredState.recoveryManagedPausedMarkets,
    recoveryManagedCancellationClientOrderIds: recoveredState.recoveryManagedCancellationClientOrderIds,
    unrequestedTerminalOrderClientIds: recoveredState.unrequestedTerminalOrderClientIds,
    replacementIntents: recoveredState.replacementIntents,
    trailingBuyRepriceIntents: recoveredState.trailingBuyRepriceIntents,
    completedOrderClientIds: recoveredState.completedOrderClientIds,
    trailingBuySymbols: recoveredState.trailingBuySymbols,
  }
  Object.defineProperty(state, "orderRegistry", {
    enumerable: true,
    get: () => recoveredState.orderRegistry,
    set: (orderRegistry) => {
      recoveredState.orderRegistry = orderRegistry
    },
  })
  return state
}

export function assertLegacyPositionReducerRuntimeAcceptance({
  legacyPositionReducerPairs,
  acceptanceComplete = false,
} = {}) {
  if (Object.keys(legacyPositionReducerPairs ?? {}).length === 0) {
    return
  }
  if (acceptanceComplete !== true) {
    throw new Error("Legacy Position Reducer remains disabled until LPR-4 integration and LPR-5 offline lifecycle acceptance are complete")
  }
}

export function assertLegacyPositionReducerEvaluatorConfigured({
  legacyPositionReducerPairs,
  evaluateLegacyPositionReducerTransition,
} = {}) {
  if (Object.keys(legacyPositionReducerPairs ?? {}).length === 0) {
    return
  }
  if (typeof evaluateLegacyPositionReducerTransition !== "function") {
    throw new Error("Configured Legacy Position Reducer routes require a production transition evaluator before broker connection")
  }
}

function getUserDataAccountBlocker({ userDataState = {} } = {}) {
  const requiresSafetyHalt = userDataState.accountingFailed === true ||
    userDataState.requiresReconciliation === true ||
    userDataState.streamUnsafe === true ||
    userDataState.safetyHaltRequired === true
  if (!requiresSafetyHalt) {
    return null
  }
  return Object.freeze({
    scope: "ACCOUNT",
    reason: "USER_DATA_RECONCILIATION_REQUIRED",
    blockerId: null,
  })
}

export function getHarvesterAccountSafetyBlocker({
  userDataState = {},
} = {}) {
  return getUserDataAccountBlocker({ userDataState })
}

function createHarvesterTradingEngineSafetyCallbacks({
  userDataState,
  accountSnapshotManagerRef,
  logger,
  onPause,
}) {
  return {
    canTrade: () => userDataState.ready,
    getAccountSafetyBlocker: () => getHarvesterAccountSafetyBlocker({
      userDataState,
    }),
    onUnownedExternalOrderObserved: ({ order } = {}) => {
      const manager = accountSnapshotManagerRef.current
      if (typeof manager?.observeExternalOrder !== "function") {
        throw new Error("Account snapshot manager cannot reconcile a newly observed external order")
      }
      return manager.observeExternalOrder({ symbol: order.market.symbol })
    },
    isStopping: () => userDataState.stopped || userDataState.shutdownRequested,
    onPause: async (pause = {}) => {
      const { symbol, reason, error } = pause
      logger?.error?.({
        message: "paused a trading pair",
        symbol,
        reason,
        error,
      })
      await onPause?.(pause)
    },
  }
}

function createHarvesterTradingEngineOperationalCallbacks(options = {}) {
  return {
    onOperationalStateSubmissionIntent: options.onOperationalStateSubmissionIntent,
    onOperationalStateSubmissionOutcome: options.onOperationalStateSubmissionOutcome,
    onOperationalStateCancellationIntent: options.onOperationalStateCancellationIntent,
    onOperationalStateCancellationOutcome: options.onOperationalStateCancellationOutcome,
    onOperationalStateStrategyMarketPaused: options.onOperationalStateStrategyMarketPaused,
    onSafetyBlockerRaised: options.onSafetyBlockerRaised,
  }
}

function createHarvesterTradingEngineCoreOptions(options = {}) {
  return {
    broker: options.broker,
    now: options.now,
    strategyPolicy: options.conservativeStrategyPolicy,
    eventPublisher: options.eventPublisher,
    appConfig: options.appConfig,
    gridPairs: options.gridPairs,
    gridRuntimes: options.gridRuntimes,
    getPortfolio: options.getPortfolio,
    getRecoveryLedger: options.getRecoveryLedger,
    getMarketMetadata: options.getMarketMetadata,
    getAccountSnapshot: options.getAccountSnapshot,
    accountSnapshotManagerRef: options.accountSnapshotManagerRef,
    refreshAccountSnapshot: options.refreshAccountSnapshot,
    getLegacyPositionReducerSellPlan: options.getLegacyPositionReducerSellPlan,
    getAdditionalTrackedBaseQuantity: options.getAdditionalTrackedBaseQuantity,
    getAdditionalTrackedQuoteCashFlow: options.getAdditionalTrackedQuoteCashFlow,
    legacyPositionReducerPairs: options.legacyPositionReducerPairs,
    aggressivePairs: options.aggressivePairs ?? {},
    aggressiveAcceptanceComplete: options.aggressiveAcceptanceComplete === true,
    getAggressiveGridState: options.getAggressiveGridState,
    transitionAggressiveGridState: options.transitionAggressiveGridState,
    getAggressiveInventoryBasisLedger: options.getAggressiveInventoryBasisLedger,
    evaluateAggressiveStrategy: options.evaluateAggressiveStrategy,
    legacyPositionReducerWorkflow: options.legacyPositionReducerWorkflow,
    legacyPositionReducerStopWorkflow: options.legacyPositionReducerStopWorkflow,
    getLegacyPositionReducerMarketMetadata: options.getLegacyPositionReducerMarketMetadata,
    evaluateLegacyPositionReducerTransition: options.evaluateLegacyPositionReducerTransition,
    updateTradingAccounting: options.updateTradingAccounting,
    updateAggressiveTradingAccounting: options.updateAggressiveTradingAccounting,
    resolveAggressiveSellFillAllocations: options.resolveAggressiveSellFillAllocations,
    createAggressiveStopWorkflow: options.createAggressiveStopWorkflow,
    createLatestTransitionEvaluator: options.createLatestTransitionEvaluator,
    strategySubmissionPolicies: options.strategySubmissionPolicies,
    createLegacyPositionReducerActionAuthorizer: options.createLegacyPositionReducerActionAuthorizer,
    createLegacyPositionReducerOrderSubmitter: options.createLegacyPositionReducerOrderSubmitter,
    handleStrategyOrderStatus: options.handleStrategyOrderStatus,
    reconcileAggressiveGridBuyOrderTerminal: options.reconcileAggressiveGridBuyOrderTerminal,
    reconcileAggressiveGridSellOrderTerminal: options.reconcileAggressiveGridSellOrderTerminal,
    updateLegacyPositionReducerAccounting: options.legacyPositionReducerWorkflow?.applyBuyFill,
    completeRecoveryCycle: options.completeRecoveryCycle,
    requireOperationalStateSubmissionDurability: options.requireOperationalStateSubmissionDurability,
    requireOperationalStateCancellationDurability: options.requireOperationalStateCancellationDurability ?? false,
    isMarketPriceFresh: options.isMarketPriceFresh,
    isMarketBookFresh: options.isMarketBookFresh,
    getVolatilityData: typeof options.candleHistoryService?.getSnapshot === "function"
      ? ({ symbol } = {}) => options.candleHistoryService.getSnapshot({ symbol })
      : undefined,
    volatilityPairs: options.volatilityPairs,
    volatilityLogger: options.volatilityLogger,
    logger: options.logger,
    legacyPositionReducerLogger: options.legacyPositionReducerLogger,
    debugLprSellOrder: options.debugLprSellOrder !== false,
    promoteLprSellOrderTraceToWarn: options.promoteLprSellOrderTraceToWarn === true,
    sharedAccountState: options.sharedAccountState,
    initialState: createRecoveredTradingEngineState(options.recoveredState),
  }
}

function createHarvesterTradingEngineOptions(options = {}) {
  return {
    ...createHarvesterTradingEngineCoreOptions(options),
    ...createHarvesterTradingEngineSafetyCallbacks({
      userDataState: options.userDataState,
      accountSnapshotManagerRef: options.accountSnapshotManagerRef,
      logger: options.logger,
      onPause: options.onPause,
    }),
    ...createHarvesterTradingEngineOperationalCallbacks(options),
  }
}

export function assertAggressiveRuntimeAcceptance({
  aggressivePairs,
  acceptanceComplete = false,
} = {}) {
  if (Object.keys(aggressivePairs ?? {}).length === 0) {
    return
  }
  if (acceptanceComplete !== true) {
    throw new Error("GC-aggressive remains disabled until its in-process lifecycle and DSR acceptance are complete")
  }
}

export function createHarvesterTradingEngine(options = {}) {
  assertAggressiveRuntimeAcceptance({
    aggressivePairs: options.aggressivePairs,
    acceptanceComplete: options.aggressiveAcceptanceComplete,
  })
  return options.createHarvesterTradingEngine(createHarvesterTradingEngineOptions(options))
}
