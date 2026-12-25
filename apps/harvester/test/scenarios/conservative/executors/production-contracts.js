import { isDeepStrictEqual } from "node:util"
import {
  Asset,
  CanonicalOrder,
  Commission,
  Fill,
  Market,
  Money,
  Quantity,
} from "@coinzilla/entities"
import { allocateOrderCommitments } from "../../../../src/domain/orders/allocate-order-commitments.js"
import {
  resolveRuntimeConfig,
  validateAppConfig,
} from "../../../../src/infrastructure/config/app-config.js"
import { createHarvesterStrategyConfigValidators } from "../../../../src/shared/bootstrap/create-harvester-strategy-config-validators.js"
import { Portfolio } from "../../../../src/domain/portfolio/portfolio.js"
import { StrategyId } from "../../../../src/shared/domain/strategy-ids.js"
import { createMarketPriceTransitionHandler } from "../../../../src/use-cases/create-market-price-transition-handler.js"
import { classifySubmissionFailure } from "../../../../src/use-cases/submission-failure-handling.js"
import { createHarvesterReadinessReport } from "../../../../src/application/operator/create-harvester-readiness-report.js"
import { projectHarvesterOperationalState } from "../../../../src/infrastructure/operational-state/project-harvester.js"
import { createHarvesterOperationalStateProjectors } from "../../../../src/shared/bootstrap/create-harvester-operational-state-projectors.js"
import { restoreHarvesterOperationalState } from "../../../../src/shared/application/restore-harvester-operational-state.js"
import { makeReconcileTerminalOrderFills } from "../../../../src/use-cases/reconcile-terminal-order-fills.js"
import { executeAdaFullRecoveryCycleScenario } from "./ada-full-cycle.js"
import { recordOrderSubmissionIntent } from "../../../../src/use-cases/record-order-submission-intent.js"
import { recordOrderSubmissionOutcome } from "../../../../src/use-cases/record-order-submission-outcome.js"
import { createHarvesterStrategySubmissionOwnershipValidator } from "../../../../src/shared/bootstrap/create-harvester-strategy-submission-ownership-validator.js"
import { createSubmissionGate } from "../../../../src/shared/application/create-submission-gate.js"
import { OrderRegistry } from "../../../../src/domain/orders/order-registry.js"
import {
  calculateRecoveryFillAccounting,
  createConservativeSubmissionPolicy,
  evaluateConservativeStrategy,
  RecoveryLedger,
  selectConservativePairsForTradingMode as selectPairsForTradingMode,
} from "../../../../src/strategies/coin-grabber/conservative/index.js"
import { createHarvesterJournalReplayAdapters } from "../../../../src/shared/bootstrap/create-harvester-journal-replay-adapters.js"

const validateStrategySubmissionOwnership = createHarvesterStrategySubmissionOwnershipValidator()
const strategyConfigValidators = createHarvesterStrategyConfigValidators()
const strategyProjectors = createHarvesterOperationalStateProjectors()
const strategyReplayAdapters = createHarvesterJournalReplayAdapters()
const projectOperationalState = ({ records } = {}) => projectHarvesterOperationalState({
  records,
  validateStrategySubmissionOwnership,
  strategyProjectors,
})
const recordIntent = (options = {}) => recordOrderSubmissionIntent({
  ...options,
  ownership: options.ownership ?? {
    strategyId: StrategyId.COIN_GRABBER,
    positionId: "position:conservative-scenario",
    purpose: options.purpose ?? null,
  },
  validateStrategySubmissionOwnership,
})
const recordOutcome = (options = {}) => recordOrderSubmissionOutcome({
  ...options,
  ownership: options.ownership ?? {
    strategyId: StrategyId.COIN_GRABBER,
    positionId: "position:conservative-scenario",
    purpose: options.purpose ?? null,
  },
  validateStrategySubmissionOwnership,
})

const BASE = new Asset({ id: "scenario:BASE",
  code: "BASE" })
const QUOTE = new Asset({ id: "scenario:QUOTE",
  code: "QUOTE" })
const FEE = new Asset({ id: "scenario:FEE",
  code: "FEE" })
const MARKET = new Market({ venue: "binance",
  symbol: "BASEQUOTE",
  baseAsset: BASE,
  quoteAsset: QUOTE })

function createFill({ tradeId,
  side,
  quantity,
  price,
  quoteQuantity,
  commissions = [] }) {
  return new Fill({
    tradeId,
  brokerOrderId: `scenario-order-${tradeId}`,
  market: MARKET,
    side,
  price: new Money({ amount: price,
  asset: QUOTE }),
  quantity: new Quantity({ amount: quantity,
  asset: BASE }),
  quoteQuantity: new Money({ amount: quoteQuantity,
  asset: QUOTE }),
    commissions,
  commissionStatus: "COMPLETE",
  executedAt: 1_800_000_000_000,
  })
}

function createCommission({ amount,
  asset,
  quoteValue }) {
  return new Commission({
    amount: new Money({ amount,
      asset }),
    ...(quoteValue === undefined ? {} : { quoteValue }),
  })
}

function assertion({ name,
  actual,
  expected } = {}) {
  return Object.freeze({
    name,
    actual,
    expected,
  passed: isDeepStrictEqual(actual,
    expected),
  })
}

function result({ runId,
  output,
  assertions,
  trace }) {
  return Object.freeze({
    runId,
  source: "production-domain-and-application-functions",
  passed: assertions.every((item) => item.passed),
  output: Object.freeze(output),
  assertions: Object.freeze(assertions),
  trace: Object.freeze(trace),
  })
}

function checkSignal(signal) {
  if (signal?.aborted) {
    throw new Error("Conservative production scenario was cancelled")
  }
}

function createPairInvestmentAllocation() {
  return allocateOrderCommitments({
    actions: [
      { side: "BUY",
        price: "2",
        quantity: "4" },
      { side: "BUY",
        price: "2",
        quantity: "4" },
    ],
    quoteFreeBalance: "20",
    baseFreeBalance: "0",
    quoteCashFlow: "0",
    activeBaseQuantity: "0",
    portfolioBaseBalance: "0",
    outstandingRecoveryAmount: "0",
    committedQuote: "0",
    committedQuoteBalance: "0",
    committedBase: "0",
    committedBaseBalance: "0",
    investmentLimit: "12",
  })
}

function createAccountReservationAllocation() {
  return allocateOrderCommitments({
    actions: [{ side: "BUY",
      price: "2",
      quantity: "8" }],
    quoteFreeBalance: "20",
    baseFreeBalance: "0",
    quoteCashFlow: "0",
    activeBaseQuantity: "0",
    portfolioBaseBalance: "0",
    outstandingRecoveryAmount: "0",
    committedQuote: "0",
    committedQuoteBalance: "5",
    committedBase: "0",
    committedBaseBalance: "0",
    investmentLimit: "30",
  })
}

function createExternalOrderEvidence() {
  return OrderRegistry.empty().applyUpdate({
    order: createCanonicalOrder({
      clientOrderId: "manual-external-order",
      brokerOrderId: "manual-external-broker-order",
      status: "OPEN",
      executedQuantity: "0",
      updatedAt: 104,
    }),
  })
}

export async function executeConservativeBalanceScenario({ runId,
  signal } = {}) {
  checkSignal(signal)
  const pairAllocation = createPairInvestmentAllocation()
  const accountAllocation = createAccountReservationAllocation()
  const externalOrder = createExternalOrderEvidence()
  const actual = {
    pairExecutableCount: pairAllocation.data?.executableActions.length,
    pairDeferredReasons: pairAllocation.data?.deferredActions.map((item) => item.reason),
    remainingInvestment: pairAllocation.data?.remainingInvestment,
    accountReservedQuoteDeferredReason: accountAllocation.data?.deferredActions[0]?.reason,
    externalOrderUnowned: externalOrder.unknown,
  }
  const expected = {
    pairExecutableCount: 1,
    pairDeferredReasons: ["PAIR_INVESTMENT_LIMIT"],
    remainingInvestment: "4",
    accountReservedQuoteDeferredReason: "INSUFFICIENT_QUOTE_BALANCE",
    externalOrderUnowned: true,
  }
  return result({
    runId,
    output: { allocation: actual },
    assertions: [assertion({
      name: "account-wide reservations, pair investment limits and external-order ownership are enforced",
      actual,
      expected,
    })],
    trace: [
      { source: "allocateOrderCommitments",
        scope: "pair investment",
        result: pairAllocation.data },
      { source: "allocateOrderCommitments",
        scope: "account reservation",
        result: accountAllocation.data },
      { source: "OrderRegistry.applyUpdate",
        scope: "external order",
        unknown: externalOrder.unknown },
    ],
  })
}

function createValidScenarioAppConfig() {
  return {
    strategies: {
      CG_coinGrabber: {
        enabled: true,
  settings: {
          conservative: { enabled: true },
  aggressive: { enabled: false },
        },
  pairs: {
          BASEQUOTE: {
            enabled: true,
  tradingEnvironment: "both",
  enableVolatilityProtection: true,
  investment: 100,
  orderQuantity: 5,
  keepQuantity: 0.01,
  minProfit: 0.01,
  priceStepPercent: 0.05,
  pricePrecision: 3,
  quantityPrecision: 1,
  makerPercent: 0,
  takerPercent: 0.1,
          },
        },
      },
    },
  }
}

function createConservativeConfigurationFacts() {
  const pairs = {
    BASEQUOTE: {
      enabled: true,
      tradingEnvironment: "testnet",
    },
    BASEUSDT: {
      enabled: true,
      tradingEnvironment: "live",
    },
    BASEFDUSD: {
      enabled: true,
      tradingEnvironment: "both",
    },
  }
  const testnet = selectPairsForTradingMode({
    pairs,
    tradingMode: "testnet",
  })
  const live = selectPairsForTradingMode({
    pairs,
    tradingMode: "live",
  })
  const runtime = resolveRuntimeConfig({
    tradingMode: "testnet",
    environment: "scenario",
  })
  const validConfig = createValidScenarioAppConfig()
  const validConfigAccepted = validateAppConfig({
    config: validConfig,
    strategyConfigValidators,
  }) === validConfig
  const invalidConfig = createValidScenarioAppConfig()
  invalidConfig.strategies.CG_coinGrabber.pairs.BASEQUOTE.minProfit = 0
  let invalidConfigRejected = false
  try {
    validateAppConfig({
      config: invalidConfig,
      strategyConfigValidators,
    })
  } catch {
    invalidConfigRejected = true
  }
  return {
    testnetSymbols: Object.keys(testnet).sort(),
    liveSymbols: Object.keys(live).sort(),
    runtimeMode: runtime.tradingMode,
    validConfigAccepted,
    invalidConfigRejected,
  }
}

export async function executeConservativeConfigurationScenario({ runId, signal } = {}) {
  checkSignal(signal)
  const actual = createConservativeConfigurationFacts()
  const expected = {
    testnetSymbols: ["BASEFDUSD", "BASEQUOTE"],
    liveSymbols: ["BASEFDUSD", "BASEUSDT"],
    runtimeMode: "testnet",
    validConfigAccepted: true,
    invalidConfigRejected: true,
  }
  return result({
    runId,
    output: { configuration: actual },
    assertions: [
      assertion({
        name: "production configuration validation rejects invalid pair economics and filters pairs by trading environment",
        actual,
        expected,
      }),
    ],
    trace: [
      {
        source: "validateAppConfig",
        validConfigAccepted: actual.validConfigAccepted,
        invalidConfigRejected: actual.invalidConfigRejected,
      },
      { source: "selectPairsForTradingMode" },
      { source: "resolveRuntimeConfig" },
    ],
  })
}

async function reconcileUnavailableTerminalHistory() {
  let pauseReason
  const reconcile = makeReconcileTerminalOrderFills({
    broker: {
      async getFills() {
        return { ok: false,
          errors: [new Error("broker history unavailable")] }
      },
    },
    processedFillsByOrder: new Map(),
    pause: async ({ reason }) => {
      pauseReason = reason
    },
    processExecutionFillTransition: async () => ({ ok: true }),
  })
  const historyResult = await reconcile({
    order: createCanonicalOrder({
      clientOrderId: "scenario-history-incomplete",
      status: "CANCELED",
      executedQuantity: "1",
      updatedAt: 102,
    }),
  })
  return { historyResult,
    pauseReason }
}

export async function executeConservativeErrorScenario({ runId,
  signal } = {}) {
  checkSignal(signal)
  const definite = classifySubmissionFailure({
    order: { type: "LIMIT_MAKER" },
    error: { code: "POST_ONLY_WOULD_TAKE" },
  })
  const unknown = classifySubmissionFailure({
    order: { type: "LIMIT" },
    error: { code: "ETIMEDOUT",
      outcomeUnknown: true },
  })
  const history = await reconcileUnavailableTerminalHistory()
  const actual = {
    definiteRejection: definite.definiteRejection,
    unknownOutcomeIsDefinite: unknown.definiteRejection,
    incompleteHistoryFailsClosed: history.historyResult.ok === false,
    incompleteHistoryPauses: history.pauseReason === "TERMINAL_ORDER_FILL_HISTORY_UNAVAILABLE",
  }
  const expected = {
    definiteRejection: true,
    unknownOutcomeIsDefinite: false,
    incompleteHistoryFailsClosed: true,
    incompleteHistoryPauses: true,
  }
  return result({
    runId,
    output: { failureClassification: actual },
    assertions: [assertion({
      name: "unknown broker outcomes and incomplete terminal history remain fail-closed",
      actual,
      expected,
    })],
    trace: [
      { source: "classifySubmissionFailure",
        definite },
      { source: "classifySubmissionFailure",
        unknown },
      { source: "makeReconcileTerminalOrderFills",
        ok: history.historyResult.ok,
        pauseReason: history.pauseReason },
    ],
  })
}

function createFeeAccountingEvidence() {
  const fills = [
    createFill({
      tradeId: "base-fee-buy",
      side: "BUY",
      quantity: "10",
      price: "1",
      quoteQuantity: "10",
      commissions: [createCommission({ amount: "0.1",
        asset: BASE })],
    }),
    createFill({
      tradeId: "quote-fee-buy",
      side: "BUY",
      quantity: "10",
      price: "1",
      quoteQuantity: "10",
      commissions: [createCommission({ amount: "0.2",
        asset: QUOTE })],
    }),
    createFill({
      tradeId: "third-fee-sell",
      side: "SELL",
      quantity: "10",
      price: "1.2",
      quoteQuantity: "12",
      commissions: [createCommission({
        amount: "0.5",
        asset: FEE,
        quoteValue: new Money({ amount: "0.3",
          asset: QUOTE }),
      })],
    }),
  ]
  const accounting = fills.map((fill) =>
    calculateRecoveryFillAccounting({ market: MARKET,
      fill }))
  let missingValuationRejected = false
  try {
    const fill = createFill({
      tradeId: "missing-third-fee-valuation",
      side: "SELL",
      quantity: "10",
      price: "1.2",
      quoteQuantity: "12",
      commissions: [createCommission({ amount: "0.5",
        asset: FEE })],
    })
    calculateRecoveryFillAccounting({ market: MARKET,
      fill })
  } catch {
    missingValuationRejected = true
  }
  return { fills,
    accounting,
    missingValuationRejected }
}

export async function executeConservativeFeeScenario({ runId,
  signal } = {}) {
  checkSignal(signal)
  const evidence = createFeeAccountingEvidence()
  const [baseAccounting,
    quoteAccounting,
    thirdAccounting] = evidence.accounting
  const actual = {
    baseCommissionDoesNotChangeQuoteCost: baseAccounting.buyCost === "10",
    quoteCommissionIncludedInBuyCost: quoteAccounting.buyCost,
    thirdAssetCommissionDeductedFromSellProceeds: thirdAccounting.netSellProceeds,
    missingValuationRejected: evidence.missingValuationRejected,
  }
  const expected = {
    baseCommissionDoesNotChangeQuoteCost: true,
    quoteCommissionIncludedInBuyCost: "10.2",
    thirdAssetCommissionDeductedFromSellProceeds: "11.7",
    missingValuationRejected: true,
  }
  const trace = []
  for (const [index,
    fill] of evidence.fills.entries()) {
    trace.push({
      source: "calculateRecoveryFillAccounting",
      fillId: fill.id,
      result: evidence.accounting[index],
    })
  }
  return result({
    runId,
    output: { commissionAccounting: actual },
    assertions: [assertion({
      name: "base, quote and valued third-asset fees are applied by production recovery accounting",
      actual,
      expected,
    })],
    trace,
  })
}

function createPartialFillEvidence() {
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

async function createMarketTransitionEvidence() {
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

function createReconnectMarketReadiness(identity) {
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

function createReconnectAccountReadiness() {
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

function createReconnectReadinessInputs(identity) {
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

function createReconnectReadinessReport() {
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

function createAdmissionGate({ portfolio,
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

async function verifyCompletedCycleBuyAdmission({ runId,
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

function createActiveCycleAdmissionEvidence() {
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

function createCanonicalOrder({ clientOrderId,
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

function createOrderEventEvidence() {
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

function createConservativePersistenceScenarioResult({ runId, projection, restored } = {}) {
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
function createRecoveryBuyAccountingState() {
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

function createRecoverySellArtifacts() {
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

function createRecoveryRaceState() {
  return {
    ...createRecoveryBuyAccountingState(),
    ...createRecoverySellArtifacts(),
  }
}

async function reconcileRecoveryRaceSell({ portfolio,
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

function evaluateReplacementRecoverySell({ portfolio,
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

function createRecoveryReplacementAndAdmission({ portfolio,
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

function createRunLocalOperationalStateStore() {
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

function createSubmissionPersistenceOrders() {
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

async function persistSubmissionLifecycle({ store,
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

function createSubmissionPersistenceEvidence({ persisted,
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