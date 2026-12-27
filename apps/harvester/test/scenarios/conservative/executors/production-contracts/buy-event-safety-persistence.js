import { strategyReplayAdapters, projectOperationalState, BASE, QUOTE, MARKET, CanonicalOrder, Money, Quantity, Portfolio, StrategyId, createHarvesterReadinessReport, projectHarvesterOperationalState, restoreHarvesterOperationalState, executeAdaFullRecoveryCycleScenario, createSubmissionGate, OrderRegistry, createConservativeSubmissionPolicy, RecoveryLedger, createFill, assertion, result, checkSignal } from "./shared.js"

export function createAdmissionGate({ portfolio,
  ledger,
  accountBlocker = null,
  operatorPaused = false } = {}) {
  const state = {
    paused: new Set(),
  durablePausedMarkets: new Set(),
  operatorPausedMarkets: new Set(operatorPaused ? [MARKET.symbol] : []),
  operatorAllBuysPaused: false,
  operatorBuyPausedMarkets: new Set(),
  shutdownBuyGate: false,
  prices: new Map([[MARKET.symbol,
    { symbol: MARKET.symbol,
  price: "1",
  timestamp: 1_800_000_000_000 }]]),
  volatilityProtection: new Map(),
  books: new Map([[MARKET.symbol,
    {}]]),
  registry: {
      getActiveOrders: () => [],
  getOwnership: () => undefined,
    },
  }
  return createSubmissionGate({
    state,
    strategySubmissionPolicies: {
      [StrategyId.COIN_GRABBER]: createConservativeSubmissionPolicy(),
    },
  getAccountSafetyBlocker: () => accountBlocker,
  isShutdownRecoverySubmissionAllowed: () => false,
  isStopping: () => false,
  hasBlockingOpenOrdersForSymbol: () => false,
  canTrade: () => true,
  isMarketPriceFresh: () => true,
  getPortfolio: () => portfolio,
  getRecoveryLedger: () => ledger,
  isVolatilityProtectionEnabledForSymbol: () => false,
  isMarketBookFresh: () => true,
  isPostOnlyOrderCrossing: () => false,
  })
}

export async function verifyCompletedCycleBuyAdmission({ runId,
  signal }) {
  const completedCycle = await executeAdaFullRecoveryCycleScenario({
    runId: `${runId}-completed-cycle`,
    scenarioId: "CON-SELL-002",
    signal,
  })
  const gate = createAdmissionGate({
    portfolio: new Portfolio(),
    ledger: RecoveryLedger.empty({ market: MARKET }),
  })
  const decision = gate({
    order: { market: MARKET,
      side: "BUY",
      type: "LIMIT_MAKER" },
    purpose: "CONSERVATIVE_BUY",
    ownership: { strategyId: StrategyId.COIN_GRABBER },
  })
  return { completedCycle,
    decision }
}

export function createActiveCycleAdmissionEvidence() {
  const fill = createFill({
    tradeId: "buy-admission-fill",
    side: "BUY",
    quantity: "5",
    price: "2",
    quoteQuantity: "10",
  })
  const portfolioResult = new Portfolio().applyFill({
    fill,
    strategyId: StrategyId.COIN_GRABBER,
  })
  const ledgerResult = RecoveryLedger.empty({ market: MARKET }).applyFill({ fill })
  const gate = createAdmissionGate({
    portfolio: portfolioResult.portfolio,
    ledger: ledgerResult.ledger,
  })
  const decision = gate({
    order: { market: MARKET,
      side: "BUY",
      type: "LIMIT_MAKER" },
    purpose: "CONSERVATIVE_BUY",
    ownership: { strategyId: StrategyId.COIN_GRABBER },
  })
  return { fill,
    portfolioResult,
    ledgerResult,
    decision }
}

export async function executeConservativeBuyScenario({ runId,
  signal } = {}) {
  checkSignal(signal)
  const active = createActiveCycleAdmissionEvidence()
  const afterCompletion = await verifyCompletedCycleBuyAdmission({ runId,
    signal })
  const actual = {
    activeInventory: active.portfolioResult.portfolio.getPosition({
      marketId: MARKET.id,
      strategyId: StrategyId.COIN_GRABBER,
    }).quantity.amount,
    recoveryCost: active.ledgerResult.ledger.buyCost,
    buyAllowed: active.decision.allowed === true,
    blockReason: active.decision.reason,
    completedCyclePassed: afterCompletion.completedCycle.passed === true,
    postCompletionBuyAllowed: afterCompletion.decision.allowed === true,
  }
  const expected = {
    activeInventory: "5",
    recoveryCost: "10",
    buyAllowed: false,
    blockReason: "CONSERVATIVE_RECOVERY_CYCLE_ACTIVE",
    completedCyclePassed: true,
    postCompletionBuyAllowed: true,
  }
  return result({
    runId,
    output: { admission: actual },
    assertions: [assertion({
      name: "BUY stays closed during recovery and reopens only after the production cycle completes",
      actual,
      expected,
    })],
    trace: [
      { source: "Portfolio.applyFill",
        fillId: active.fill.id,
        applied: active.portfolioResult.applied },
      { source: "RecoveryLedger.applyFill",
        fillId: active.fill.id,
        buyCost: active.ledgerResult.ledger.buyCost },
      { source: "createSubmissionGate",
        stage: "active recovery",
        decision: active.decision },
      { source: "executeAdaFullRecoveryCycleScenario",
        passed: afterCompletion.completedCycle.passed === true },
      { source: "createSubmissionGate",
        stage: "after completed cycle",
        decision: afterCompletion.decision },
    ],
  })
}

export function createCanonicalOrder({ clientOrderId,
  status,
  executedQuantity,
  updatedAt,
  brokerOrderId } = {}) {
  return new CanonicalOrder({
    clientOrderId,
    ...(status === "PENDING" ? {} : {
      brokerOrderId: brokerOrderId ?? "scenario-broker-order",
    }),
    providerInstanceId: "scenario-provider",
    providerType: "binance",
    accountId: "scenario-account",
    market: MARKET,
    side: "BUY",
    type: "LIMIT_MAKER",
    limitPrice: new Money({ amount: "1",
      asset: QUOTE }),
    originalQuantity: new Quantity({ amount: "10",
      asset: BASE }),
    executedQuantity: new Quantity({ amount: executedQuantity,
      asset: BASE }),
    status,
    createdAt: 100,
    ...(status === "PENDING" ? {} : { acknowledgedAt: 101 }),
    updatedAt,
    ...(["FILLED",
      "CANCELED",
      "REJECTED",
      "EXPIRED"].includes(status)
      ? { completedAt: updatedAt }
      : {}),
  })
}

export function createOrderEventEvidence() {
  const pending = createCanonicalOrder({
    clientOrderId: "scenario-owned-order",
    status: "PENDING",
    executedQuantity: "0",
  })
  const registered = OrderRegistry.empty().registerPending({ order: pending })
  const openOrder = createCanonicalOrder({
    clientOrderId: "scenario-owned-order",
    status: "OPEN",
    executedQuantity: "0",
    updatedAt: 102,
  })
  const opened = registered.registry.applyUpdate({ order: openOrder })
  const duplicate = opened.registry.applyUpdate({ order: openOrder })
  const partial = duplicate.registry.applyUpdate({
    order: createCanonicalOrder({
      clientOrderId: "scenario-owned-order",
      status: "PARTIALLY_FILLED",
      executedQuantity: "4",
      updatedAt: 103,
    }),
  })
  const stale = partial.registry.applyUpdate({
    order: createCanonicalOrder({
      clientOrderId: "scenario-owned-order",
      status: "OPEN",
      executedQuantity: "0",
      updatedAt: 101,
    }),
  })
  const external = stale.registry.applyUpdate({
    order: createCanonicalOrder({
      clientOrderId: "manual-external-order",
      brokerOrderId: "manual-external-broker-order",
      status: "OPEN",
      executedQuantity: "0",
      updatedAt: 104,
    }),
  })
  return { opened,
    duplicate,
    partial,
    stale,
    external }
}

export async function executeConservativeEventScenario({ runId,
  signal } = {}) {
  checkSignal(signal)
  const evidence = createOrderEventEvidence()
  const actual = {
    finalStatus: evidence.partial.registry.getOrder({
      clientOrderId: "scenario-owned-order",
    }).status,
    duplicateIgnored: evidence.duplicate.duplicate === true || evidence.duplicate.applied === false,
    staleUpdateIgnored: evidence.stale.stale,
    externalOrderUnowned: evidence.external.unknown,
    registeredOrderCount: evidence.stale.registry.orders.length,
  }
  const expected = {
    finalStatus: "PARTIALLY_FILLED",
    duplicateIgnored: true,
    staleUpdateIgnored: true,
    externalOrderUnowned: true,
    registeredOrderCount: 1,
  }
  return result({
    runId,
    output: { eventOrdering: actual },
    assertions: [assertion({
      name: "production order registry handles duplicate and stale events without adopting external orders",
      actual,
      expected,
    })],
    trace: [
      { source: "OrderRegistry.applyUpdate",
        status: "OPEN",
        applied: evidence.opened.applied },
      { source: "OrderRegistry.applyUpdate",
        status: "duplicate OPEN",
        duplicate: evidence.duplicate.duplicate },
      { source: "OrderRegistry.applyUpdate",
        status: "PARTIALLY_FILLED",
        applied: evidence.partial.applied },
      { source: "OrderRegistry.applyUpdate",
        status: "stale OPEN",
        stale: evidence.stale.stale },
      { source: "OrderRegistry.applyUpdate",
        status: "external OPEN",
        unknown: evidence.external.unknown },
    ],
  })
}

export async function executeConservativeSafetyScenario({ runId,
  signal } = {}) {
  checkSignal(signal)
  const portfolio = new Portfolio()
  const gate = createAdmissionGate({
    portfolio,
  ledger: RecoveryLedger.empty({ market: MARKET }),
  accountBlocker: { scope: "ACCOUNT",
  reason: "SCENARIO_ACCOUNT_SAFETY_HALT" },
  })
  const buy = gate({
    order: { market: MARKET,
  side: "BUY",
  type: "LIMIT_MAKER" },
  purpose: "CONSERVATIVE_BUY",
  ownership: { strategyId: StrategyId.COIN_GRABBER },
  })
  const sell = gate({
    order: { market: MARKET,
  side: "SELL",
  type: "LIMIT_MAKER" },
  purpose: "RECOVERY_SELL",
  ownership: { strategyId: StrategyId.COIN_GRABBER },
  })
  const actual = {
    buyBlocked: buy.allowed === false,
  sellBlocked: sell.allowed === false,
  buyReason: buy.reason,
  sellReason: sell.reason,
  }
  const expected = {
    buyBlocked: true,
  sellBlocked: true,
  buyReason: "ACCOUNT_SAFETY_BLOCKER_ACTIVE",
  sellReason: "ACCOUNT_SAFETY_BLOCKER_ACTIVE",
  }
  return result({
    runId,
  output: { safetyAdmission: actual },
  assertions: [assertion({ name: "an account-scoped safety blocker closes both BUY and recovery SELL submission paths",
  actual,
  expected })],
  trace: [{ source: "createSubmissionGate",
  side: "BUY",
  decision: buy },
    { source: "createSubmissionGate",
  side: "SELL",
  decision: sell }],
  })
}

export async function executeConservativePersistenceBoundaryScenario({ runId,
  signal } = {}) {
  checkSignal(signal)
  const report = createHarvesterReadinessReport({
    runtime: { runtimeState: "STARTING",
  tradingEnabled: false,
  userData: { ready: false },
  observedAt: 600 },
  readinessInputs: {
      processContinuity: { restorationEnabled: false,
  candidateOnly: true },
  configuration: { marketSnapshotRequired: false },
    },
  markets: [],
  observedAt: 600,
  })
  const actual = {
    restorationEnabled: report.restorationEnabled,
  tradingGateOpen: report.tradingGateOpen,
  authorizationGrantedByReport: report.authorizationGrantedByReport,
  }
  const expected = {
    restorationEnabled: false,
  tradingGateOpen: false,
  authorizationGrantedByReport: false,
  }
  return result({
    runId,
  output: { persistenceBoundary: actual },
  assertions: [assertion({ name: "offline continuity evidence never enables runtime restoration or grants trading authorization",
  actual,
  expected })],
  trace: [{ source: "createHarvesterReadinessReport",
  restorationEnabled: report.restorationEnabled,
  tradingGateOpen: report.tradingGateOpen }],
  })
}

export function createConservativePersistenceScenarioResult({ runId, projection, restored } = {}) {
  const actual = {
    projectionSucceeded: projection.ok === true,
    candidateCreated: restored.ok === true,
    candidateOnly: restored.data?.candidateOnly,
    restorationEnabled: restored.data?.restorationEnabled,
    requiresExchangeReconciliation: restored.data?.requiresExchangeReconciliation,
    historyCoverageComplete: restored.data?.historyCoverageComplete,
  }
  const expected = {
    projectionSucceeded: true,
    candidateCreated: true,
    candidateOnly: true,
    restorationEnabled: false,
    requiresExchangeReconciliation: true,
    historyCoverageComplete: false,
  }
  return result({
    runId,
    output: { offlinePersistence: actual },
    assertions: [assertion({
      name: "a verified durable-fact read creates an offline candidate only and never restores a trading runtime",
      actual,
      expected,
    })],
    trace: [
      {
        source: "projectHarvesterOperationalState",
        ok: projection.ok,
      },
      {
        source: "restoreHarvesterOperationalState",
        ok: restored.ok,
        candidateOnly: restored.data?.candidateOnly,
      },
    ],
  })
}

export async function executeConservativePersistenceScenario({ runId, signal } = {}) {
  checkSignal(signal)
  // HSR deliberately denies filesystem access. The real append-only file store
  // and crash boundaries are exercised by the direct Operational State tests;
  // this scenario verifies the production offline-restoration use case through
  // its already-verified durable-read port.
  const operationalStateStore = Object.freeze({
    readAll: async () => ({
      ok: true,
      data: {
        records: Object.freeze([]),
        durableWriteSupported: true,
        lastCommittedSequence: 0,
        lastCommittedDigest: "0".repeat(64),
      },
    }),
  })
  const projection = projectOperationalState({ records: [] })
  const restored = await restoreHarvesterOperationalState({
    operationalStateStore,
    marketMetadata: new Map([[MARKET.symbol, MARKET]]),
    projectOperationalState,
    strategyReplayAdapters,
  })
  return createConservativePersistenceScenarioResult({
    runId,
    projection,
    restored,
  })
}
