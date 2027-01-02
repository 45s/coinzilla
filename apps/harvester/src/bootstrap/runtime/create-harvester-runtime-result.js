import { toResult } from "@coinzilla/utils"
import { resolveHarvesterRuntimeMarketDataMetadata } from "./market-data-provider-identities.js"

function createAggressiveRuntimeControlDescriptors({ resources, value } = {}) {
  return {
    stopAggressiveMarket: value((input) => {
      const operation = resources.tradingEngine?.stopAggressiveMarket
      return typeof operation === "function"
        ? operation(input)
        : toResult({ error: new Error("GC strategy runtime is unavailable") })
    }),
    resumeAggressiveMarket: value((input) => {
      const operation = resources.tradingEngine?.resumeAggressiveMarket
      return typeof operation === "function"
        ? operation(input)
        : toResult({ error: new Error("GC strategy runtime is unavailable") })
    }),
    isAggressiveMarketStopped: value((input) =>
      resources.tradingEngine?.isAggressiveMarketStopped?.(input) === true),
  }
}

function createBrokerHistoryReaderDescriptor({ resources, value } = {}) {
  return {
    getBrokerHistoryReader: value(() => Object.freeze({
      getCanonicalOrderHistory: (input) => resources.broker.getCanonicalOrderHistory(input),
      getCanonicalOrder: (input) => resources.broker.getCanonicalOrder(input),
      getExchangeMarkets: () => resources.broker.getExchangeMarkets(),
      ...(typeof resources.broker.getOpenOrders === "function" ? {
        getOpenOrders: (input) => resources.broker.getOpenOrders(input),
      } : {}),
      getFills: (input) => resources.broker.getFills(input),
      getPrices: (input) => resources.broker.getPrices(input),
    })),
  }
}

function createExchangeAccountUpdateDescriptor({ resources, value } = {}) {
  return {
    subscribeExchangeAccountUpdates: value((listener) => {
      if (typeof listener !== "function") {
        throw new TypeError("Exchange account update listener must be a function")
      }
      resources.exchangeAccountUpdateListeners.add(listener)
      return () => resources.exchangeAccountUpdateListeners.delete(listener)
    }),
  }
}

function hasSafeUserDataState(state) {
  const checks = [
    state.ready === true,
    state.preflightComplete === true,
    state.tradingActivationDeferred !== true,
    state.accountRecoverySnapshotRequired !== true || state.accountRecoverySnapshotVerified === true,
    state.stopped !== true,
    state.shutdownRequested !== true,
    state.marketIntakeStopped !== true,
    state.accountingFailed !== true,
    state.requiresReconciliation !== true,
    state.streamUnsafe !== true,
    state.pendingRecovery !== true,
    state.safetyHaltRequired !== true,
    !state.retryableRecoveryFailure,
  ]
  return checks.every(Boolean)
}

function isUserDataReady({ resources }) {
  const subscription = resources.userDataSubscription
  const subscriptionEstablished = typeof subscription?.disconnect === "function"
    || typeof subscription?.unsubscribe === "function"
  return subscriptionEstablished && hasSafeUserDataState(resources.userDataState)
}

function isMutationReady({ startup, resources }) {
  return startup.tradingEnabled === true && isUserDataReady({ resources })
}

function createTradingConsoleMergePort({ identity, startup, resources }) {
  const requiredMethods = [
    "getManualOpenOrders",
    "getManualOrder",
    "getManualMarketRules",
    "getExchangeMarkets",
    "getOpenOrders",
    "getOrderPriceBounds",
    "cancelOrder",
    "placeOrder",
  ]
  if (requiredMethods.some(method => typeof resources.broker?.[method] !== "function")) {
    return undefined
  }
  return Object.freeze({
    providerType: identity.providerType,
    providerInstanceId: identity.providerInstanceId,
    accountId: identity.accountId,
    environment: startup.tradingMode,
    getManualOpenOrders: input => resources.broker.getManualOpenOrders(input),
    getManualOrder: input => resources.broker.getManualOrder(input),
    getManualMarketRules: input => resources.broker.getManualMarketRules(input),
    getExchangeMarkets: () => resources.broker.getExchangeMarkets(),
    getOpenOrders: input => resources.broker.getOpenOrders(input),
    getOrderPriceBounds: input => resources.broker.getOrderPriceBounds(input),
    cancelOrder: input => resources.broker.cancelOrder(input),
    placeOrder: input => resources.broker.placeOrder(input),
    isUserDataReady: () => isUserDataReady({ resources }),
    isMutationReady: () => isMutationReady({
      startup,
      resources,
    }),
  })
}

function createTradingConsoleMergePortDescriptor({ identity, startup, resources, value }) {
  return {
    getTradingConsoleMergePort: value(() => createTradingConsoleMergePort({
      identity,
      startup,
      resources,
    })),
  }
}

function createMarketDataLifecycleDescriptors({ marketDataLifecycle, userDataEvents, completeStartup, value }) {
  return {
    startMarketData: value(async () => {
      const result = await marketDataLifecycle.start()
      if (result?.ok === false) {
        throw result.errors?.[0] ?? new Error("Harvester market-data startup failed")
      }
      completeStartup()
      return result
    }),
    stopMarketData: value(marketDataLifecycle.stop),
    drainUserDataEvents: value(userDataEvents.drainUserDataEvents),
  }
}

function createHarvesterRuntimePropertyDescriptors({
  identity,
  startup,
  portfolio,
  resources,
  accountSnapshots,
  userDataEvents,
  marketDataLifecycle,
  completeStartup,
} = {}) {
  const value = (propertyValue) => ({
    value: propertyValue,
    enumerable: true,
    configurable: true,
    writable: true,
  })
  const getter = (get) => ({
    get,
    enumerable: true,
    configurable: true,
  })
  return {
    getOperator: value(() => startup.operatorControlLifecycle?.getOperator?.()),
    ...createTradingConsoleMergePortDescriptor({
      identity,
      startup,
      resources,
      value,
    }),
    ...createBrokerHistoryReaderDescriptor({
      resources,
      value,
    }),
    userDataReady: getter(() => resources.userDataState.ready),
    userDataStatus: getter(() => resources.userDataState.status),
    portfolio: getter(() => portfolio.getPortfolio()),
    recoveredState: getter(() => portfolio.recoveredState),
    subscriptions: getter(() => [...new Set(resources.subscriptions.map(({ symbol }) => symbol))]),
    getExchangeAccountSnapshot: value(() => resources.broker.getAccountSnapshot()),
    refreshAccountSnapshot: value(accountSnapshots.refreshAccountSnapshot),
    getExchangeOpenOrders: value(() => resources.broker.getOpenOrders()),
    getOrderOwnership: value((input) => resources.tradingEngine?.getOrderOwnership(input)),
    ...createExchangeAccountUpdateDescriptor({
      resources,
      value,
    }),
    getVolatilityData: value(({ symbol } = {}) => resources.candleHistoryService.getSnapshot({ symbol })),
    getVolatilityProtectionState: value(({ symbol } = {}) => resources.tradingEngine?.getVolatilityProtectionState({ symbol })),
    ...createAggressiveRuntimeControlDescriptors({
      resources,
      value,
    }),
    ...createMarketDataLifecycleDescriptors({
      marketDataLifecycle,
      userDataEvents,
      completeStartup,
      value,
    }),
  }
}

export function createHarvesterRuntimeResult({
  startup,
  portfolio,
  resources,
  accountSnapshots,
  stop,
  userDataEvents,
  marketDataLifecycle,
  completeStartup,
} = {}) {
  const { identity } = portfolio.accountRuntime
  const marketData = resolveHarvesterRuntimeMarketDataMetadata({ startup })
  const runtime = {
    appConfig: startup.appConfig,
    eventPublisher: startup.eventPublisher,
    environment: startup.environment,
    brokerName: startup.brokerName,
    account: identity,
    providerInstanceId: identity.providerInstanceId,
    providerType: identity.providerType,
    accountId: identity.accountId,
    required: startup.providerRequired !== false,
    ...marketData,
    executionRoutes: Object.freeze([...(startup.executionRoutes ?? [])]),
    executionEnabled: startup.tradingEnabled === true && marketData.executionSymbols.length > 0,
    tradingMode: startup.tradingMode,
    tradingEnabled: startup.tradingEnabled === true && marketData.executionSymbols.length > 0,
    strategyMode: "conservative",
    processMarketPrice: portfolio.processMarketPrice,
    updatePortfolio: portfolio.updatePortfolio,
    updateTradingAccounting: portfolio.updateTradingAccounting,
    updateAggressiveTradingAccounting: portfolio.updateAggressiveTradingAccounting,
    getRecoveryLedger: portfolio.getRecoveryLedger,
    getAggressiveInventoryBasisLedger: portfolio.getAggressiveInventoryBasisLedger,
    getMarketMetadata: portfolio.getMarketMetadata,
    getAccountSnapshot: portfolio.getAccountSnapshot,
    connected: true,
    stop,
  }
  Object.defineProperties(runtime, createHarvesterRuntimePropertyDescriptors({
    identity,
    startup,
    portfolio,
    resources,
    accountSnapshots,
    userDataEvents,
    marketDataLifecycle,
    completeStartup,
  }))
  return Object.freeze(runtime)
}
