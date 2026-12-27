import { MARKET, Portfolio, StrategyId, createMarketPriceTransitionHandler, createHarvesterReadinessReport, RecoveryLedger, createFill, assertion, result, checkSignal } from "./shared.js"

export function createPartialFillEvidence() {
  const fill = createFill({
    tradeId: "partial-fill",
    side: "BUY",
    quantity: "5",
    price: "2",
    quoteQuantity: "10",
  })
  const portfolioFirst = new Portfolio().applyFill({
    fill,
    strategyId: StrategyId.COIN_GRABBER,
  })
  const ledgerFirst = RecoveryLedger.empty({ market: MARKET }).applyFill({ fill })
  const portfolioDuplicate = portfolioFirst.portfolio.applyFill({
    fill,
    strategyId: StrategyId.COIN_GRABBER,
  })
  const ledgerDuplicate = ledgerFirst.ledger.applyFill({ fill })
  const conflictingFill = createFill({
    tradeId: "partial-fill",
    side: "BUY",
    quantity: "6",
    price: "2",
    quoteQuantity: "12",
  })
  let portfolioConflictRejected = false
  let ledgerConflictRejected = false
  try {
    portfolioFirst.portfolio.applyFill({
      fill: conflictingFill,
      strategyId: StrategyId.COIN_GRABBER,
    })
  } catch {
    portfolioConflictRejected = true
  }
  try {
    ledgerFirst.ledger.applyFill({ fill: conflictingFill })
  } catch {
    ledgerConflictRejected = true
  }
  return {
    fill,
    portfolioFirst,
    ledgerFirst,
    portfolioDuplicate,
    ledgerDuplicate,
    portfolioConflictRejected,
    ledgerConflictRejected,
  }
}

export async function executeConservativeFillScenario({ runId,
  signal } = {}) {
  checkSignal(signal)
  const evidence = createPartialFillEvidence()
  const position = evidence.portfolioFirst.portfolio.getPosition({
    marketId: MARKET.id,
    strategyId: StrategyId.COIN_GRABBER,
  })
  const actual = {
    quantityAfterFirstFill: position.quantity.amount,
    portfolioDuplicateApplied: evidence.portfolioDuplicate.applied,
    ledgerDuplicateApplied: evidence.ledgerDuplicate.applied,
    portfolioConflictRejected: evidence.portfolioConflictRejected,
    ledgerConflictRejected: evidence.ledgerConflictRejected,
    acceptedFillCount: evidence.portfolioFirst.portfolio.appliedFillIds.length,
  }
  const expected = {
    quantityAfterFirstFill: "5",
    portfolioDuplicateApplied: false,
    ledgerDuplicateApplied: false,
    portfolioConflictRejected: true,
    ledgerConflictRejected: true,
    acceptedFillCount: 1,
  }
  return result({
    runId,
    output: { fillAccounting: actual },
    assertions: [assertion({
      name: "partial fill accounting is idempotent and conflicting execution identity is rejected",
      actual,
      expected,
    })],
    trace: [
      { source: "Portfolio.applyFill",
        fillId: evidence.fill.id,
        applied: evidence.portfolioFirst.applied },
      { source: "RecoveryLedger.applyFill",
        fillId: evidence.fill.id,
        applied: evidence.ledgerFirst.applied },
      { source: "Portfolio.applyFill",
        fillId: evidence.fill.id,
        applied: evidence.portfolioDuplicate.applied },
      { source: "RecoveryLedger.applyFill",
        fillId: evidence.fill.id,
        applied: evidence.ledgerDuplicate.applied },
    ],
  })
}

export async function createMarketTransitionEvidence() {
  const state = {
    prices: new Map([["BASEQUOTE",
      Object.freeze({ symbol: "BASEQUOTE",
      price: "1.1",
      timestamp: 100 })]]),
    marketPriceEventIds: new Map([["BASEQUOTE",
      1]]),
    deferredEvaluations: new Set(),
    lastBuyPrices: new Map(),
    buyReferenceOverrides: new Map(),
    lastAdjustmentPrices: new Map(),
    paused: new Set(),
    operatorPausedMarkets: new Set(),
    trailingBuy: new Map(),
    registry: { getActiveOrders: () => [],
      getOwnership: () => undefined },
  }
  const trace = []
  const handler = createMarketPriceTransitionHandler({
    state,
    isMarketPriceFresh: (price) => price.timestamp >= 200,
    getCurrentMarketMetadata: () => ({ market: { id: MARKET.id } }),
    logger: { debug: ({ message }) => trace.push(message) },
    getPortfolio: () => ({ value: {} }),
    getRecoveryLedger: () => ({ value: {} }),
    canTrade: () => true,
    nextMarketPriceEventId: () => 2,
    maybeReplaceTrailingBuy: async () => ({ ok: true,
      data: { route: "trailing" } }),
    evaluateLatestTransition: async () => ({ ok: true,
      data: { route: "evaluate" } }),
  })
  const stale = await handler({
    symbol: "BASEQUOTE",
    priceEvent: { symbol: "BASEQUOTE",
      price: "1.2",
      timestamp: 150 },
  })
  const accepted = await handler({
    symbol: "BASEQUOTE",
    priceEvent: { symbol: "BASEQUOTE",
      price: "1.3",
      timestamp: 250 },
  })
  return { state,
    trace,
    stale,
    accepted }
}

export async function executeConservativeMarketScenario({ runId,
  signal } = {}) {
  checkSignal(signal)
  const evidence = await createMarketTransitionEvidence()
  const actual = {
    staleReason: evidence.stale.data?.reason,
    stalePricePreserved: evidence.state.prices.get("BASEQUOTE").price === "1.3",
    acceptedPrice: evidence.state.prices.get("BASEQUOTE").price,
    acceptedEventId: evidence.state.marketPriceEventIds.get("BASEQUOTE"),
    acceptedTransition: evidence.accepted.data?.route,
  }
  const expected = {
    staleReason: "STALE_MARKET_PRICE",
    stalePricePreserved: true,
    acceptedPrice: "1.3",
    acceptedEventId: 2,
    acceptedTransition: "evaluate",
  }
  return result({
    runId,
    output: { marketTransition: actual },
    assertions: [assertion({
      name: "stale market data cannot replace the accepted production price snapshot",
      actual,
      expected,
    })],
    trace: [{ source: "createMarketPriceTransitionHandler",
      events: evidence.trace }],
  })
}

export function createReconnectMarketReadiness(identity) {
  return {
    BASEQUOTE: {
      route: {
        expected: identity,
        actual: identity,
        priceSubscriptionReady: true,
        bookSubscriptionReady: true,
      },
      price: {
        valid: true,
        fresh: true,
        timestamp: 500,
        source: "WEBSOCKET",
        websocketEventReceived: true,
      },
      book: { required: true,
        fresh: true,
        timestamp: 500,
        eventReceived: true },
      volatility: { enabled: false },
      externalOrdersPolicy: "IGNORE",
      unownedOrderObserved: false,
    },
  }
}

export function createReconnectAccountReadiness() {
  return {
    preflight: { completed: true,
      durable: true,
      sourceTime: 490,
      balanceCount: 0 },
    openOrders: {
      completed: true,
      durable: true,
      observedAt: 495,
      orderCount: 0,
      readiness: "READY",
      blockReasons: [],
      unownedSymbols: [],
    },
  }
}

export function createReconnectReadinessInputs(identity) {
  return {
    configuration: { validated: true,
      enabledMarkets: ["BASEQUOTE"] },
    broker: { connected: true,
      identity,
      capabilities: { validated: true,
      missing: [] } },
    account: createReconnectAccountReadiness(),
    userData: {
      subscriptionEstablished: true,
      preflightComplete: true,
      requiresReconciliation: false,
      accountingFailed: false,
      streamUnsafe: false,
      pendingRecovery: false,
      safetyHaltRequired: false,
    },
    processContinuity: {
      storeConfigured: true,
      previousProcessStarted: false,
      recoveryEnabled: false,
      restorationEnabled: false,
    },
    markets: createReconnectMarketReadiness(identity),
  }
}

export function createReconnectReadinessReport() {
  const identity = {
    providerInstanceId: "scenario-provider",
    providerType: "binance",
    environment: "testnet",
  }
  return createHarvesterReadinessReport({
    runtime: {
      runtimeState: "RUNNING",
      startupBoundary: false,
      tradingEnabled: true,
      tradingMode: "testnet",
      broker: "binance",
      stopping: false,
      startupComplete: true,
      userData: { ready: true,
        status: "READY",
        lastEventAt: 500,
        ageMs: 0 },
    },
    markets: [{
      symbol: "BASEQUOTE",
      enabled: true,
      marketMetadataReady: true,
      orderType: "LIMIT_MAKER",
      volatilityProtection: null,
    }],
    readinessInputs: createReconnectReadinessInputs(identity),
    observedAt: 500,
  })
}

export async function executeConservativeRuntimeScenario({ runId,
  signal } = {}) {
  checkSignal(signal)
  const startup = createHarvesterReadinessReport({
    runtime: {
      runtimeState: "STARTING",
      tradingEnabled: true,
      userData: { ready: false },
      observedAt: 500,
    },
    markets: [],
    readinessInputs: { configuration: { marketSnapshotRequired: true } },
    observedAt: 500,
  })
  const reconnected = createReconnectReadinessReport()
  const actual = {
    startupStatus: startup.status,
    startupTradingGateClosed: startup.tradingGateOpen === false,
    reconnectStatus: reconnected.status,
    reconnectTradingGateOpen: reconnected.tradingGateOpen === true,
  }
  const expected = {
    startupStatus: "BLOCKED",
    startupTradingGateClosed: true,
    reconnectStatus: "HEALTHY",
    reconnectTradingGateOpen: true,
  }
  return result({
    runId,
    output: { readiness: actual },
    assertions: [assertion({
      name: "startup remains blocked until authoritative user-data and account readiness are restored",
      actual,
      expected,
    })],
    trace: [
      { source: "createHarvesterReadinessReport",
        stage: "startup",
        status: startup.status },
      { source: "createHarvesterReadinessReport",
        stage: "reconnected",
        status: reconnected.status },
    ],
  })
}
