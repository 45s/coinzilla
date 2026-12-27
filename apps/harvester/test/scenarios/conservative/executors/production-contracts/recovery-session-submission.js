import { projectOperationalState, recordIntent, recordOutcome, BASE, QUOTE, MARKET, CanonicalOrder, Fill, Money, Quantity, Portfolio, StrategyId, projectHarvesterOperationalState, makeReconcileTerminalOrderFills, recordOrderSubmissionIntent, recordOrderSubmissionOutcome, createSubmissionGate, evaluateConservativeStrategy, RecoveryLedger, createFill, assertion, result, checkSignal } from "./shared.js"
import { createAdmissionGate, executeConservativePersistenceScenario } from "./buy-event-safety-persistence.js"

export function createRecoveryBuyAccountingState() {
  const fills = [
    createFill({
      tradeId: "recovery-initial-buy",
      side: "BUY",
      quantity: "5",
      price: "2",
      quoteQuantity: "10",
    }),
    createFill({
      tradeId: "recovery-late-buy",
      side: "BUY",
      quantity: "1",
      price: "2",
      quoteQuantity: "2",
    }),
  ]
  let portfolio = new Portfolio()
  let ledger = RecoveryLedger.empty({ market: MARKET })
  for (const fill of fills) {
    const { portfolio: updatedPortfolio } = portfolio.applyFill({ fill,
      strategyId: StrategyId.COIN_GRABBER })
    const { ledger: updatedLedger } = ledger.applyFill({ fill })
    portfolio = updatedPortfolio
    ledger = updatedLedger
  }
  return { portfolio,
    ledger }
}

export function createRecoverySellArtifacts() {
  const sellFill = new Fill({
    tradeId: "recovery-sell-cancel-race",
    brokerOrderId: "scenario-recovery-sell-order",
    market: MARKET,
    side: "SELL",
    price: new Money({ amount: "2.5",
      asset: QUOTE }),
    quantity: new Quantity({ amount: "2",
      asset: BASE }),
    quoteQuantity: new Money({ amount: "5",
      asset: QUOTE }),
    commissions: [],
    commissionStatus: "COMPLETE",
    executedAt: 1_800_000_000_001,
  })
  const sellOrder = new CanonicalOrder({
    clientOrderId: "scenario-recovery-sell-client",
    brokerOrderId: "scenario-recovery-sell-order",
    providerInstanceId: "scenario-provider",
    providerType: "binance",
    accountId: "scenario-account",
    market: MARKET,
    side: "SELL",
    type: "LIMIT_MAKER",
    limitPrice: new Money({ amount: "2.5",
      asset: QUOTE }),
    originalQuantity: new Quantity({ amount: "5",
      asset: BASE }),
    executedQuantity: new Quantity({ amount: "2",
      asset: BASE }),
    status: "CANCELED",
    createdAt: 100,
    acknowledgedAt: 101,
    updatedAt: 102,
    completedAt: 102,
  })
  return { sellFill,
    sellOrder }
}

export function createRecoveryRaceState() {
  return {
    ...createRecoveryBuyAccountingState(),
    ...createRecoverySellArtifacts(),
  }
}

export async function reconcileRecoveryRaceSell({ portfolio,
  ledger,
  sellFill,
  sellOrder }) {
  const appliedFillIds = []
  let nextPortfolio = portfolio
  let nextLedger = ledger
  let terminalReconciled = false
  const reconcile = makeReconcileTerminalOrderFills({
    broker: {
      async getFills() {
        return { ok: true,
          data: [sellFill] }
      },
    },
    processedFillsByOrder: new Map(),
    pause: async () => {},
    processExecutionFillTransition: async ({ fill }) => {
      const portfolioUpdate = nextPortfolio.applyFill({ fill,
        strategyId: StrategyId.COIN_GRABBER })
      const ledgerUpdate = nextLedger.applyFill({ fill })
      nextPortfolio = portfolioUpdate.portfolio
      nextLedger = ledgerUpdate.ledger
      appliedFillIds.push(fill.id)
      return { ok: true }
    },
    onTerminalOrderReconciled: async ({ canonicalFills }) => {
      terminalReconciled = canonicalFills.length === 1
      return { ok: true }
    },
  })
  const reconciliation = await reconcile({ order: sellOrder,
    eventFill: sellFill })
  return { portfolio: nextPortfolio,
    ledger: nextLedger,
    appliedFillIds,
    terminalReconciled,
    reconciliation }
}

export function evaluateReplacementRecoverySell({ portfolio,
  ledger }) {
  const decision = evaluateConservativeStrategy({
    marketPrice: { symbol: MARKET.symbol,
      price: "2.5",
      timestamp: 1_800_000_000_000 },
    pairConfig: {
      orderQuantity: 5,
      keepQuantity: 0,
      minProfit: 0.01,
      makerPercent: 0,
      takerPercent: 0,
      priceStepPercent: 0.05,
    },
    settings: {},
    portfolio,
    recoveryLedger: ledger,
    marketMetadata: {
      market: MARKET,
      orderType: "LIMIT_MAKER",
      tradingRules: {
        constraints: [
          { type: "PRICE_INCREMENT",
            status: "SUPPORTED",
            value: { amount: "0.01" } },
          { type: "QUANTITY_INCREMENT",
            status: "SUPPORTED",
            value: { amount: "0.01" } },
          { type: "MIN_QUANTITY",
            status: "SUPPORTED",
            value: { amount: "0.01" } },
          { type: "MIN_NOTIONAL",
            status: "SUPPORTED",
            value: { amount: "1" } },
        ],
      },
    },
    activeOrders: [],
  })
  return {
    decision,
    sell: decision.actions.find((action) =>
      action.side === "SELL" && action.purpose === "RECOVERY_SELL"),
  }
}

export function createRecoveryReplacementAndAdmission({ portfolio,
  ledger }) {
  const admission = createAdmissionGate({ portfolio,
    ledger })({
    order: { market: MARKET,
      side: "BUY",
      type: "LIMIT_MAKER" },
    purpose: "CONSERVATIVE_BUY",
    ownership: { strategyId: StrategyId.COIN_GRABBER },
  })
  const replacement = evaluateReplacementRecoverySell({ portfolio,
    ledger })
  return { admission,
    replacement }
}

export async function executeConservativePreExistingBuyRecoveryScenario({ runId,
  signal } = {}) {
  checkSignal(signal)
  const initial = createRecoveryRaceState()
  const reconciled = await reconcileRecoveryRaceSell(initial)
  const postReconcile = createRecoveryReplacementAndAdmission(reconciled)
  const actual = {
    replacementRecoverySellCreated: postReconcile.replacement.sell !== undefined,
    replacementSellQuantity: postReconcile.replacement.sell?.quantity ?? null,
    buyActionCreated: postReconcile.replacement.decision.actions.some((action) => action.side === "BUY"),
    reconciliationSucceeded: reconciled.reconciliation.ok === true,
    reconciledFillCount: reconciled.reconciliation.data?.fillCount,
    appliedSellFillCount: reconciled.appliedFillIds.length,
    duplicateStreamRestFillAppliedOnce: reconciled.appliedFillIds.length === 1,
    terminalTransitionConfirmed: reconciled.terminalReconciled,
    remainingPositionQuantity: reconciled.portfolio.getPosition({
      marketId: MARKET.id,
      strategyId: StrategyId.COIN_GRABBER,
    }).quantity.amount,
    buyAdmissionBlocked: postReconcile.admission.allowed === false,
    buyAdmissionReason: postReconcile.admission.reason,
  }
  const expected = {
    replacementRecoverySellCreated: true,
    replacementSellQuantity: "4",
    buyActionCreated: false,
    reconciliationSucceeded: true,
    reconciledFillCount: 1,
    appliedSellFillCount: 1,
    duplicateStreamRestFillAppliedOnce: true,
    terminalTransitionConfirmed: true,
    remainingPositionQuantity: "4",
    buyAdmissionBlocked: true,
    buyAdmissionReason: "CONSERVATIVE_RECOVERY_CYCLE_ACTIVE",
  }
  return result({
    runId,
    output: { preExistingBuyRecovery: actual },
    assertions: [assertion({
      name: "cancel-race fills reconcile once, replace the recovery SELL and keep BUY admission closed",
      actual,
      expected,
    })],
    trace: [
      { source: "Portfolio.applyFill",
        stage: "initial and late BUY fills",
        quantity: "6" },
      { source: "makeReconcileTerminalOrderFills",
        result: reconciled.reconciliation.data },
      { source: "Portfolio.applyFill",
        stage: "terminal recovery SELL fill",
        fillId: initial.sellFill.id },
      { source: "evaluateConservativeStrategy",
        recoverySell: postReconcile.replacement.sell },
      { source: "createSubmissionGate",
        decision: postReconcile.admission },
    ],
  })
}

export async function executeConservativeSessionIsolationScenario({ runId,
  signal } = {}) {
  checkSignal(signal)
  const projection = await projectOperationalState({ records: [] })
  const portfolio = new Portfolio()
  const ledger = RecoveryLedger.empty({ market: MARKET })
  const gate = createAdmissionGate({ portfolio,
    ledger })
  const freshSessionBuy = gate({
    order: { market: MARKET,
  side: "BUY",
  type: "LIMIT_MAKER" },
  purpose: "CONSERVATIVE_BUY",
  ownership: { strategyId: StrategyId.COIN_GRABBER },
  })
  const actual = {
    priorSessionProjectionSucceeded: projection.ok === true,
  priorSessionCount: projection.data?.sessions?.length ?? 0,
  priorRecoveryCycleCount: projection.data?.recoveryCycles?.length ?? 0,
  freshPortfolioPositionCount: portfolio.positions.length,
  freshSessionBuyAllowed: freshSessionBuy.allowed === true,
  restorationEnabled: projection.data?.restorationEnabled,
  }
  const expected = {
    priorSessionProjectionSucceeded: true,
  priorSessionCount: 0,
  priorRecoveryCycleCount: 0,
  freshPortfolioPositionCount: 0,
  freshSessionBuyAllowed: true,
  restorationEnabled: false,
  }
  return result({
    runId,
  output: { sessionIsolation: actual },
  assertions: [assertion({ name: "an empty current-session projection excludes prior trading state while fresh-session admission remains independently available",
  actual,
  expected })],
  trace: [
      { source: "projectHarvesterOperationalState",
  ok: projection.ok,
  sessionCount: projection.data?.sessions?.length ?? 0 },
      { source: "createSubmissionGate",
  decision: freshSessionBuy },
    ],
  })
}

export function createRunLocalOperationalStateStore() {
  const records = []
  const store = {
    async append(fact) {
      const existing = records.find((record) => record.factId === fact.factId)
      if (existing) {
        return { ok: true,
          data: { durable: true,
          duplicate: true,
          record: existing } }
      }
      const record = Object.freeze({ ...fact,
        sequence: records.length + 1 })
      records.push(record)
      return { ok: true,
        data: { durable: true,
        record } }
    },
    async readAll() {
      return {
        ok: true,
        data: {
          durableWriteSupported: true,
          records: [...records],
          lastCommittedSequence: records.length,
          lastCommittedDigest: "a".repeat(64),
        },
      }
    },
  }
  return { store }
}

export function createSubmissionPersistenceOrders() {
  const pendingOrder = new CanonicalOrder({
    clientOrderId: "scenario-persisted-intent",
    providerInstanceId: "scenario-provider",
    providerType: "binance",
    accountId: "scenario-account",
    market: MARKET,
    side: "BUY",
    type: "LIMIT_MAKER",
    limitPrice: new Money({ amount: "1",
      asset: QUOTE }),
    originalQuantity: new Quantity({ amount: "5",
      asset: BASE }),
    executedQuantity: new Quantity({ amount: "0",
      asset: BASE }),
    status: "PENDING",
    createdAt: 100,
  })
  const acknowledgedOrder = new CanonicalOrder({
    clientOrderId: pendingOrder.clientOrderId,
    brokerOrderId: "scenario-acknowledged-order",
    providerInstanceId: pendingOrder.providerInstanceId,
    providerType: pendingOrder.providerType,
    accountId: pendingOrder.accountId,
    market: MARKET,
    side: "BUY",
    type: "LIMIT_MAKER",
    limitPrice: pendingOrder.limitPrice,
    originalQuantity: pendingOrder.originalQuantity,
    executedQuantity: new Quantity({ amount: "0",
      asset: BASE }),
    status: "OPEN",
    createdAt: 100,
    acknowledgedAt: 101,
    updatedAt: 101,
  })
  return { pendingOrder,
    acknowledgedOrder }
}

export async function persistSubmissionLifecycle({ store,
  pendingOrder,
  acknowledgedOrder }) {
  const intent = await recordIntent({
    operationalStateStore: store,
    order: pendingOrder,
    purpose: "CONSERVATIVE_BUY",
  })
  const afterIntent = await store.readAll()
  const replayedIntent = await recordIntent({
    operationalStateStore: store,
    order: pendingOrder,
    purpose: "CONSERVATIVE_BUY",
  })
  const outcome = await recordOutcome({
    operationalStateStore: store,
    order: acknowledgedOrder,
    outcome: "ACKNOWLEDGED",
    purpose: "CONSERVATIVE_BUY",
  })
  const finalState = await store.readAll()
  return { intent,
    afterIntent,
    replayedIntent,
    outcome,
    finalState }
}

export function createSubmissionPersistenceEvidence({ persisted,
  offlineBoundary }) {
  const actual = {
    intentDurablyCommitted: persisted.intent.ok === true && persisted.intent.data?.durable === true,
    intentSurvivesSimulatedCrashBoundary: persisted.afterIntent.data.records.length === 1 &&
      persisted.afterIntent.data.records[0].factType === "ORDER_SUBMISSION_INTENT",
    duplicateIntentIsIdempotent: persisted.replayedIntent.ok === true &&
      persisted.replayedIntent.data?.durable === true &&
      persisted.replayedIntent.data?.duplicate === true &&
      persisted.afterIntent.data.records.length === 1,
    offlineProjectionRemainsCandidateOnly: offlineBoundary.passed === true,
    outcomeDurablyCommitted: persisted.outcome.ok === true && persisted.outcome.data?.durable === true,
    orderedFacts: persisted.finalState.data.records.map((record) => record.factType),
    committedSequence: persisted.finalState.data.lastCommittedSequence,
  }
  const expected = {
    intentDurablyCommitted: true,
    intentSurvivesSimulatedCrashBoundary: true,
    duplicateIntentIsIdempotent: true,
    offlineProjectionRemainsCandidateOnly: true,
    outcomeDurablyCommitted: true,
    orderedFacts: ["ORDER_SUBMISSION_INTENT",
      "ORDER_SUBMISSION_OUTCOME"],
    committedSequence: 2,
  }
  const trace = [
    { source: "recordOrderSubmissionIntent",
      ok: persisted.intent.ok,
      durable: persisted.intent.data?.durable },
    { source: "OperationalStateStore.readAll",
      stage: "after intent",
      sequence: persisted.afterIntent.data.lastCommittedSequence },
    { source: "recordOrderSubmissionIntent",
      replayed: persisted.replayedIntent.data?.duplicate === true },
    { source: "executeConservativePersistenceScenario",
      passed: offlineBoundary.passed },
    { source: "recordOrderSubmissionOutcome",
      ok: persisted.outcome.ok,
      durable: persisted.outcome.data?.durable },
    { source: "OperationalStateStore.readAll",
      stage: "after acknowledgement",
      sequence: persisted.finalState.data.lastCommittedSequence },
  ]
  return { actual,
    expected,
    trace }
}

export async function executeConservativeSubmissionPersistenceScenario({ runId,
  signal } = {}) {
  checkSignal(signal)
  const { store } = createRunLocalOperationalStateStore()
  const orders = createSubmissionPersistenceOrders()
  const persisted = await persistSubmissionLifecycle({ store,
    ...orders })
  const offlineBoundary = await executeConservativePersistenceScenario({
    runId: `${runId}-offline-boundary`,
    signal,
  })
  const evidence = createSubmissionPersistenceEvidence({ persisted,
    offlineBoundary })
  return result({
    runId,
    output: { durableIntent: evidence.actual },
    assertions: [assertion({
      name: "production submission intent and outcome use the run-local durable store port in order",
      actual: evidence.actual,
      expected: evidence.expected,
    })],
    trace: evidence.trace,
  })
}
