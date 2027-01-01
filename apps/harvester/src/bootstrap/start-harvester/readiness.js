import { BROKER_PORT_METHODS } from "../../application/ports/broker.port.js"
import { isMarketDataFresh, MARKET_DATA_MAX_AGE_MS } from "../../domain/market/is-market-data-fresh.js"
import { EXTERNAL_ORDERS_POLICIES } from "../../domain/external-orders-policy.js"
import { isLegacyPositionReducerStrategyId, normalizeStrategyId, StrategyId } from "../../shared/domain/strategy-ids.js"
import { connectBroker } from "../broker/connect-broker.js"
import { createHarvesterUserDataState, getHarvesterAccountSafetyBlocker } from "../harvester-runtime-setup.js"

function createHarvesterRuntimeResources() {
  return {
    broker: undefined,
    brokerConnection: undefined,
    subscriptions: [],
    marketPriceIntake: new Map(),
    bookSubscriptions: [],
    userDataSubscription: undefined,
    lastReportedUserDataReady: undefined,
    userDataState: createHarvesterUserDataState(),
    exchangeAccountUpdateListeners: new Set(),
    tradingEngine: undefined,
    hasCanonicalOwnershipReconciliation: false,
  }
}

async function connectHarvesterRuntimeBroker({ startup, resources } = {}) {
  const startedAt = startup.now()
  try {
    resources.broker = await connectBroker({
      brokerAdapterFactory: startup.brokerAdapterFactory,
      env: startup.env,
      providerIdentity: startup.providerIdentity,
      brokerName: startup.brokerName,
      tradingMode: startup.tradingMode,
      eventPublisher: startup.eventPublisher,
      logger: startup.logger,
      requiredCapabilities: startup.requiredCapabilities,
      onBrokerConnected: startup.onBrokerConnected,
    })
    const connectedAt = startup.now()
    resources.brokerConnection = Object.freeze({
      connected: true,
      startedAt,
      connectedAt,
      elapsedMs: Math.max(0, connectedAt - startedAt),
      errorCode: null,
      requiredExchangeCapabilities: Object.freeze([...(startup.requiredCapabilities ?? [])]),
      exchangeCapabilitiesValidated: (startup.requiredCapabilities ?? []).length > 0,
    })
  } catch (error) {
    const failedAt = startup.now()
    resources.brokerConnection = Object.freeze({
      connected: false,
      startedAt,
      connectedAt: null,
      failedAt,
      elapsedMs: Math.max(0, failedAt - startedAt),
      errorCode: getSafeStartupErrorCode({ error,
fallbackCode: "BROKER_CONNECTION_FAILED" }),
      requiredExchangeCapabilities: Object.freeze([...(startup.requiredCapabilities ?? [])]),
      exchangeCapabilitiesValidated: false,
    })
    throw error
  }
}

function createHarvesterBrokerCapabilitySnapshot({
  broker,
  requiredExchangeCapabilities = [],
  exchangeCapabilitiesValidated = false,
} = {}) {
  const required = [...BROKER_PORT_METHODS]
  const missing = required.filter((method) => typeof broker?.[method] !== "function")
  return Object.freeze({
    validated: Boolean(broker) && missing.length === 0,
    required: Object.freeze(required),
    missing: Object.freeze(missing),
    exchangeRequired: Object.freeze([...requiredExchangeCapabilities]),
    exchangeValidated: requiredExchangeCapabilities.length === 0
      ? null
      : exchangeCapabilitiesValidated === true,
  })
}

function hasUnownedOpenOrdersForMarket({ symbol, account, accountSnapshotManager } = {}) {
  const unownedSymbols = account.openOrders?.unownedSymbols
  if (Array.isArray(unownedSymbols) && unownedSymbols.includes(symbol)) {
    return true
  }
  return accountSnapshotManager?.hasUnownedOpenOrdersForSymbol({ symbol }) === true
}

function getCandleHistoryReadinessSnapshot({ resources, symbol, enabled } = {}) {
  if (!enabled) {
    return null
  }
  try {
    return resources.candleHistoryService.getSnapshot({ symbol })
  } catch {
    return { ok: false }
  }
}

function getMarketPriceSource({ intake } = {}) {
  if (intake.hasFreshWebSocketPrice === true) {
    return "WEBSOCKET"
  }
  if (intake.initialPriceSeeded === true) {
    return "INITIAL_SEED"
  }
  return "UNKNOWN"
}

function createMarketReadinessInput({ symbol, pairConfig, startup, resources, account, accountSnapshotManager } = {}) {
  const intake = resources.marketPriceIntake.get(symbol) ?? {}
  const externalOrdersPolicy = pairConfig.externalOrdersPolicy ?? EXTERNAL_ORDERS_POLICIES.IGNORE
  const unownedOrderObserved = hasUnownedOpenOrdersForMarket({
    symbol,
    account,
    accountSnapshotManager,
  })
  const hasLegacyPositionReducerRoute = (startup.executionRoutes ?? []).some((route) =>
    route.symbol === symbol && isLegacyPositionReducerStrategyId(route.strategyId))
  // LPR needs market data to evaluate and report WAIT; retain Conservative-only BLOCK behavior.
  const routeRequired = hasLegacyPositionReducerRoute ||
    !(unownedOrderObserved && externalOrdersPolicy === EXTERNAL_ORDERS_POLICIES.BLOCK)
  const volatilityEnabled = pairConfig.enableVolatilityProtection !== false
  const volatilitySnapshot = getCandleHistoryReadinessSnapshot({
    resources,
    symbol,
    enabled: volatilityEnabled,
  })
  return [symbol, {
    route: {
      required: routeRequired,
      expected: startup.marketDataProviderIdentities?.[symbol] ?? null,
      priceSourceIdentity: intake.marketPriceSourceIdentity ?? null,
      bookSourceIdentity: intake.bookSourceIdentity ?? null,
      priceSubscriptionReady: intake.marketPriceSubscriptionReady === true,
      bookSubscriptionReady: intake.bookSubscriptionReady === true,
    },
    price: {
      source: getMarketPriceSource({ intake }),
      websocketEventReceived: intake.hasFreshWebSocketPrice === true,
      freshnessThresholdMs: MARKET_DATA_MAX_AGE_MS,
    },
    book: {
      eventReceived: intake.hasFreshWebSocketBook === true,
      freshnessThresholdMs: MARKET_DATA_MAX_AGE_MS,
    },
    volatility: {
      enabled: volatilityEnabled,
      snapshot: volatilitySnapshot,
    },
    externalOrdersPolicy,
    unownedOrderObserved,
  }]
}
function createHarvesterMarketReadinessInputs({ startup, resources, account, accountSnapshotManager } = {}) {
  const pairConfigs = new Map(Object.entries(startup.pairs ?? {}))
  for (const [symbol, pairConfig] of Object.entries(startup.legacyPositionReducerPairs ?? {})) {
    if (!pairConfigs.has(symbol)) {
      pairConfigs.set(symbol, pairConfig)
    }
  }
  return Object.fromEntries([...pairConfigs.entries()].map(([symbol, pairConfig]) =>
    createMarketReadinessInput({
      symbol,
      pairConfig,
      startup,
      resources,
      account,
      accountSnapshotManager,
    })))
}

function createHarvesterReadinessConfiguration({ startup } = {}) {
  const configuredMarkets = new Set([
    ...Object.keys(startup.pairs ?? {}),
    ...Object.keys(startup.legacyPositionReducerPairs ?? {}),
  ])
  const enabledMarkets = startup.enabledSymbols ?? [...configuredMarkets]
  const executionRoutes = Array.isArray(startup.executionRoutes) ? startup.executionRoutes : []
  // Conservative operator snapshots are not authoritative for Grid-only or LPR-only routes.
  const conservativeRouteSymbols = new Set(executionRoutes.length === 0
    ? Object.keys(startup.pairs ?? {})
    : executionRoutes
      .filter((route) =>
        normalizeStrategyId({ strategyId: route.strategyId }) === StrategyId.COIN_GRABBER)
      .map((route) => route.symbol)
      .filter((symbol) => typeof symbol === "string"))
  const conservativeMarkets = enabledMarkets.filter((symbol) =>
    conservativeRouteSymbols.has(symbol))
  const marketSnapshotRequired = conservativeMarkets.length > 0
  return Object.freeze({
    validated: typeof startup.configurationFingerprint === "string" &&
      startup.configurationFingerprint.length > 0,
    enabledMarkets: Object.freeze([...enabledMarkets]),
    conservativeMarkets: Object.freeze([...conservativeMarkets]),
    marketSnapshotRequired,
  })
}

function createHarvesterReadinessBroker({ startup, resources, accountIdentity } = {}) {
  return Object.freeze({
    connected: resources.brokerConnection?.connected === true,
    identity: accountIdentity,
    connection: resources.brokerConnection ?? null,
    capabilities: createHarvesterBrokerCapabilitySnapshot({
      broker: resources.broker,
      requiredExchangeCapabilities: startup.requiredCapabilities ?? [],
      exchangeCapabilitiesValidated: resources.brokerConnection?.exchangeCapabilitiesValidated === true,
    }),
  })
}

function createHarvesterReadinessAccountSafety({ safetyBlocker } = {}) {
  return Object.freeze({
    blocker: safetyBlocker
      ? Object.freeze({
        scope: safetyBlocker.scope ?? null,
        reason: safetyBlocker.reason ?? null,
        blockerId: safetyBlocker.blockerId ?? null,
      })
      : null,
  })
}

function createHarvesterReadinessUserData({ resources } = {}) {
  const { userDataState, userDataSubscription } = resources
  return Object.freeze({
    subscriptionEstablished: typeof userDataSubscription?.disconnect === "function" ||
      typeof userDataSubscription?.unsubscribe === "function",
    preflightComplete: userDataState.preflightComplete === true,
    tradingActivationDeferred: userDataState.tradingActivationDeferred === true,
    requiresReconciliation: userDataState.requiresReconciliation === true,
    accountingFailed: userDataState.accountingFailed === true,
    streamUnsafe: userDataState.streamUnsafe === true,
    pendingRecovery: userDataState.pendingRecovery === true,
    safetyHaltRequired: userDataState.safetyHaltRequired === true,
    retryableRecoveryFailure: Boolean(userDataState.retryableRecoveryFailure),
    status: userDataState.status,
    lastStatusEventAt: userDataState.lastStatusEventAt,
  })
}

function createInitialStrategyMarketReadiness({
  symbol,
  intake,
  resources,
  now,
} = {}) {
  const currentTime = typeof now === "function" ? now() : Date.now()
  const priceTimestamp = Number.isSafeInteger(intake.lastPriceTimestamp)
    ? intake.lastPriceTimestamp
    : null
  const priceAgeMs = priceTimestamp === null
    ? null
    : currentTime - priceTimestamp
  const priceFresh = priceTimestamp !== null && isMarketDataFresh({
    timestamp: priceTimestamp,
    now: currentTime,
  })
  return {
    symbol,
    eventDelivery: {
      status: "WAITING",
      receivedCount: 0,
      lastReceivedAt: null,
      reasonCode: "NO_MARKET_EVENT_RECEIVED",
    },
    evaluation: {
      status: "WAITING",
      count: 0,
      lastEvaluatedAt: null,
      durationMs: null,
      reasonCode: "EVALUATION_NOT_STARTED",
    },
    decision: {
      status: "WAITING",
      action: null,
      reasonCode: "EVALUATION_NOT_STARTED",
    },
    inputSummary: {
      priceFresh,
      priceTimestamp,
      priceAgeMs,
      priceMaxAgeMs: MARKET_DATA_MAX_AGE_MS,
      priceSource: intake.lastPriceSource ?? null,
      bookFresh: intake.hasFreshWebSocketBook === true,
      accountReady: resources.userDataState.ready === true,
      reconciliationComplete: resources.userDataState.requiresReconciliation !== true,
    },
  }
}

function resolveStrategyExternalOrdersPolicy({ strategyId, symbol, startup, marketInput } = {}) {
  const pairConfig = isLegacyPositionReducerStrategyId(strategyId)
    ? startup?.legacyPositionReducerPairs?.[symbol]
    : undefined
  return pairConfig?.externalOrdersPolicy ?? marketInput.externalOrdersPolicy
}

function applyStrategyMarketReadinessBlock({ market, reasonCode } = {}) {
  market.status = "BLOCKED"
  market.eventDelivery = {
    status: "BLOCKED",
    receivedCount: market.eventDelivery.receivedCount,
    lastReceivedAt: market.eventDelivery.lastReceivedAt,
    reasonCode,
  }
  market.evaluation = {
    ...market.evaluation,
    status: "SKIPPED",
    reasonCode,
  }
  market.decision = {
    status: "BLOCKED",
    action: null,
    reasonCode,
  }
}

function addIgnoredExternalOrderWarning({ market, externalOrdersPolicy, marketInput } = {}) {
  if (externalOrdersPolicy === EXTERNAL_ORDERS_POLICIES.IGNORE && marketInput.unownedOrderObserved === true) {
    market.warnings = [...(market.warnings ?? []), "EXTERNAL_ORDERS_IGNORED_BY_POLICY"]
  }
}

function createStrategyMarketReadiness({ route, strategyId, resources, marketReadinessInputs, startup } = {}) {
  const intake = resources.marketPriceIntake.get(route.symbol) ?? {}
  const state = intake.strategyHealth?.[strategyId]
  const initial = createInitialStrategyMarketReadiness({
    symbol: route.symbol,
    intake,
    resources,
    now: startup.now,
  })
  const market = state
    ? {
      ...initial,
      ...state,
      inputSummary: {
        ...initial.inputSummary,
        ...state.inputSummary,
      },
    }
    : initial
  const marketInput = marketReadinessInputs?.[route.symbol] ?? {}
  const externalOrdersPolicy = resolveStrategyExternalOrdersPolicy({
    strategyId,
    symbol: route.symbol,
    startup,
    marketInput,
  })
  const blockedByExternalOrders = externalOrdersPolicy === EXTERNAL_ORDERS_POLICIES.BLOCK &&
    marketInput.unownedOrderObserved === true
  const blockedByMarketData = intake.marketPriceSubscriptionReady !== true
  const blockedByFreshPrice = market.inputSummary.priceFresh !== true
  market.blockedByFreshPrice = blockedByFreshPrice

  if (blockedByExternalOrders || blockedByMarketData || blockedByFreshPrice) {
    let reasonCode = "MARKET_PRICE_NOT_FRESH"
    if (blockedByMarketData) {
      reasonCode = "MARKET_DATA_SUBSCRIPTION_NOT_READY"
    }
    if (blockedByExternalOrders) {
      reasonCode = "EXTERNAL_ORDERS_POLICY_BLOCK"
    }
    applyStrategyMarketReadinessBlock({
      market,
      reasonCode,
    })
  } else {
    addIgnoredExternalOrderWarning({
      market,
      externalOrdersPolicy,
      marketInput,
    })
  }
  return market
}

export function createHarvesterStrategyReadinessInputs({
  startup,
  resources,
  marketReadinessInputs,
} = {}) {
  const strategies = new Map()
  for (const route of startup.executionRoutes ?? []) {
    if (typeof route.symbol !== "string" || typeof route.strategyId !== "string") {
      continue
    }
    const strategyId = normalizeStrategyId({ strategyId: route.strategyId })
    const strategy = strategies.get(strategyId) ?? {
      strategyId,
      configured: "ENABLED",
      runtime: resources.tradingEngine ? "INITIALIZED" : "NOT_INITIALIZED",
      markets: [],
    }
    const marketAlreadyIncluded = strategy.markets.some((market) =>
      market.symbol === route.symbol)
    if (!marketAlreadyIncluded) {
      strategy.markets.push(createStrategyMarketReadiness({
        route,
        strategyId,
        resources,
        marketReadinessInputs,
        startup,
      }))
    }
    strategies.set(strategyId, strategy)
  }
  return [...strategies.values()]
}

function createHarvesterReadinessInputs({ startup, portfolio, resources } = {}) {
  const accountSnapshotManager = startup.accountSnapshotManagerRef.current
  const account = accountSnapshotManager?.getReadinessSnapshot?.() ?? {}
  const safetyBlocker = getHarvesterAccountSafetyBlocker({
    userDataState: resources.userDataState,
  })
  const markets = createHarvesterMarketReadinessInputs({
    startup,
    resources,
    account,
    accountSnapshotManager,
  })
  return Object.freeze({
    configuration: createHarvesterReadinessConfiguration({ startup }),
    broker: createHarvesterReadinessBroker({
      startup,
      resources,
      accountIdentity: portfolio.accountRuntime.identity,
    }),
    account,
    accountSafety: createHarvesterReadinessAccountSafety({ safetyBlocker }),
    userData: createHarvesterReadinessUserData({ resources }),
    processContinuity: startup.processContinuity ?? {
      storeConfigured: false,
      previousProcessStarted: null,
      recoveryEnabled: null,
      restorationEnabled: false,
    },
    markets: Object.freeze(markets),
    strategies: Object.freeze(createHarvesterStrategyReadinessInputs({
      startup,
      resources,
      marketReadinessInputs: markets,
    })),
  })
}

function getSafeStartupErrorCode({ error, fallbackCode } = {}) {
  const code = error?.code
  if (typeof code === "string" && /^[A-Z0-9_]{1,80}$/.test(code)) {
    return code
  }
  return fallbackCode
}

export {
  connectHarvesterRuntimeBroker,
  createHarvesterBrokerCapabilitySnapshot,
  createHarvesterReadinessConfiguration,
  createHarvesterReadinessInputs,
  createHarvesterRuntimeResources,
  getSafeStartupErrorCode,
}