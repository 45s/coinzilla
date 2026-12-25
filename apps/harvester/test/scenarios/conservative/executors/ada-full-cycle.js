import {
  Asset,
  CanonicalOrder,
  Commission,
  Fill,
  Market,
  Money,
  Quantity,
  TradingRules,
} from "@coinzilla/entities"
import { compareDecimal, multiplyDecimal, subtractDecimal } from "@coinzilla/utils"
import { StrategyId } from "../../../../src/shared/domain/strategy-ids.js"
import {
  conservativeStrategyPolicy,
  evaluateConservativeStrategy,
  recordRecoveryCycleCompleted,
  recordRecoveryCycleNotCompleted,
} from "../../../../src/strategies/coin-grabber/conservative/index.js"
import { createHarvesterTradingEngine as createHarvesterTradingEngineFactory } from "../../../../src/shared/bootstrap/create-harvester-trading-engine.js"
import { resolveBinanceProviderIdentity } from "../../../../src/bootstrap/providers/resolve-binance-provider-identity.js"
import { createAccountRuntimeRegistry } from "../../../../src/application/providers/account-runtime-registry.js"
import { createConservativePortfolioWorkflow } from "../../../../test-support/conservative-portfolio-workflow.js"
import { createHarnessBroker } from "../../../../test-support/conservative-trading-engine-harness.js"
import {
  createOperationalStateCallbacks,
  createHarvesterTradingEngine as composeHarvesterTradingEngine,
} from "../../../../src/bootstrap/harvester-runtime-setup.js"
import { createLatestTransitionEvaluator } from "../../../../src/shared/bootstrap/create-latest-transition-evaluator.js"
import { createUserDataEventHandler } from "../../../../src/bootstrap/user-data/create-user-data-event-handler.js"
import { recordExecutionFill } from "../../../../src/use-cases/record-execution-fill.js"
import { recordOrderSubmissionIntent } from "../../../../src/use-cases/record-order-submission-intent.js"
import { recordOrderSubmissionOutcome } from "../../../../src/use-cases/record-order-submission-outcome.js"
import { recordOrderCancellationIntent } from "../../../../src/use-cases/record-order-cancellation-intent.js"
import { recordOrderCancellationOutcome } from "../../../../src/use-cases/record-order-cancellation-outcome.js"
import { recordSafetyBlockerRaised, recordStrategyMarketControl } from "../../../../src/use-cases/record-safety-control-facts.js"
import { recordProcessStarted } from "../../../../src/use-cases/record-process-started.js"
import { recordConfigurationBaseline } from "../../../../src/use-cases/record-configuration-baseline.js"
import { projectHarvesterOperationalState } from "../../../../src/infrastructure/operational-state/project-harvester.js"
import { createHarvesterStrategySubmissionOwnershipValidator } from "../../../../src/shared/bootstrap/create-harvester-strategy-submission-ownership-validator.js"
import { createHarvesterOperationalStateProjectors } from "../../../../src/shared/bootstrap/create-harvester-operational-state-projectors.js"
import {
  canonicalStringifyOperationalStateValue,
  digestOperationalStateRecord,
  normalizeOperationalStateRecordedAt,
} from "../../../../src/infrastructure/operational-state/operational-state-canonical.js"

const BASE_ASSET = new Asset({
  id: "scenario:ADA",
  code: "ADA",
})
const QUOTE_ASSET = new Asset({
  id: "scenario:USDT",
  code: "USDT",
})
const MARKET = new Market({
  venue: "binance",
  symbol: "ADAUSDT",
  baseAsset: BASE_ASSET,
  quoteAsset: QUOTE_ASSET,
})
const NOW = 1_800_000_000_000
const validateStrategySubmissionOwnership = createHarvesterStrategySubmissionOwnershipValidator()
const strategyProjectors = createHarvesterOperationalStateProjectors()
const MIN_PROFIT = "0.05"
const PAIR_CONFIG = Object.freeze({
  enabled: true,
  investment: 15.3,
  orderQuantity: 100,
  sellQuantity: 100,
  keepQuantity: 0,
  minProfit: 0.05,
  priceStepPercent: 0.05,
  makerPercent: 0.1,
  takerPercent: 0.1,
  thirdAssetFeeQuoteValue: "0",
  pricePrecision: 4,
  quantityPrecision: 1,
})
const MARKET_METADATA = Object.freeze({
  market: MARKET,
  orderType: "LIMIT_MAKER",
  supportedOrderTypes: Object.freeze(["LIMIT_MAKER", "LIMIT"]),
  unvalidatedConstraints: Object.freeze([]),
  metadataCapturedAt: NOW,
  tradingRules: new TradingRules({
    market: MARKET,
    constraints: [
      {
        type: "PRICE_INCREMENT",
        status: "SUPPORTED",
        value: new Money({
          amount: "0.0001",
          asset: QUOTE_ASSET,
        }),
      },
      {
        type: "QUANTITY_INCREMENT",
        status: "SUPPORTED",
        value: new Quantity({
          amount: "0.1",
          asset: BASE_ASSET,
        }),
      },
      {
        type: "MIN_QUANTITY",
        status: "SUPPORTED",
        value: new Quantity({
          amount: "0.1",
          asset: BASE_ASSET,
        }),
      },
      {
        type: "MIN_NOTIONAL",
        status: "SUPPORTED",
        value: new Money({
          amount: "5",
          asset: QUOTE_ASSET,
        }),
      },
    ],
  }),
})
const APP_CONFIG = Object.freeze({
  strategies: {
    [StrategyId.COIN_GRABBER]: {
      enabled: true,
      settings: {
        conservative: { enabled: true },
        aggressive: { enabled: false },
      },
      pairs: {
        [MARKET.symbol]: PAIR_CONFIG,
      },
    },
  },
})
const QUIET_LOGGER = Object.freeze({
  debug: () => undefined,
  info: () => undefined,
  warning: () => undefined,
  error: () => undefined,
})

function verifyScenarioOperationalStateBacking({ records }) {
  let previousDigest = null
  const factIds = new Set()
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index]
    const { digest, ...body } = record
    if (record.sequence !== String(index) || record.previousDigest !== previousDigest) {
      return {
        valid: false,
        reason: "sequence-or-chain-link-mismatch",
      }
    }
    if (factIds.has(record.factId) || digestOperationalStateRecord(body) !== digest) {
      return {
        valid: false,
        reason: "duplicate-fact-or-digest-mismatch",
      }
    }
    factIds.add(record.factId)
    previousDigest = digest
  }
  return {
    valid: true,
    recordCount: records.length,
  }
}

function createScenarioOperationalStateAppender({ backing, runtimeSessionId, now }) {
  return async (fact) => {
    const existing = backing.factIds.get(fact.factId)
    if (existing) {
      const sameFact = existing.factType === fact.factType &&
        canonicalStringifyOperationalStateValue(existing.data) ===
          canonicalStringifyOperationalStateValue(fact.data)
      if (!sameFact) {
        return {
          ok: false,
          errors: [new Error("Scenario persistence adapter rejected a conflicting fact ID")],
        }
      }
      return {
        ok: true,
        data: {
          durable: true,
          duplicate: true,
          record: existing,
        },
      }
    }
    const previous = backing.records.at(-1)
    const body = {
      formatVersion: 1,
      schemaVersion: 1,
      sequence: String(backing.records.length),
      factId: fact.factId,
      factType: fact.factType,
      runtimeSessionId,
      recordedAt: normalizeOperationalStateRecordedAt(now()),
      previousDigest: previous?.digest ?? null,
      data: fact.data,
    }
    const record = {
      ...body,
      digest: digestOperationalStateRecord(body),
    }
    backing.records.push(record)
    backing.factIds.set(record.factId, record)
    return {
      ok: true,
      data: {
        durable: true,
        duplicate: false,
        record,
      },
    }
  }
}

function createScenarioOperationalStateStoreVerifier({ backing }) {
  return async () => {
    const verification = verifyScenarioOperationalStateBacking({
      records: backing.records,
    })
    if (!verification.valid) {
      return {
        ok: false,
        errors: [
          new Error(
            `Scenario persistence simulation integrity failure: ${verification.reason}`,
          ),
        ],
      }
    }
    return {
      ok: true,
      data: {
        valid: true,
        simulatedCommit: true,
        recordCount: verification.recordCount,
      },
    }
  }
}

function createScenarioOperationalStateStore({ backing }) {
  const runtimeSessionId = "dsr-ada-full-cycle-session"
  const now = () => new Date(NOW + backing.records.length)
  const append = createScenarioOperationalStateAppender({
    backing,
    runtimeSessionId,
    now,
  })
  const initialize = async () => {
    if (backing.records.length === 0) {
      await append({
        factId: "durable-facts:genesis",
        factType: "LEDGER_INITIALIZED",
        data: { schemaVersion: 1 },
      })
    }
    return {
      ok: true,
      data: {
        durable: true,
        record: backing.records[0],
      },
    }
  }
  const readAll = async () => ({
    ok: true,
    data: {
      records: [...backing.records],
      durableWriteSupported: true,
    },
  })
  return Object.freeze({
    runtimeSessionId,
    initialize,
    append,
    readAll,
    verify: createScenarioOperationalStateStoreVerifier({ backing }),
  })
}

async function readOperationalStateRecords({ store }) {
  const result = await store.readAll()
  if (result?.ok !== true || result.data?.durableWriteSupported !== true) {
    throw result?.errors?.[0] ?? new Error("Scenario persistence simulation read failed")
  }
  return result.data.records
}

async function createScenarioRunStore() {
  const backing = {
    records: [],
    factIds: new Map(),
  }
  const store = createScenarioOperationalStateStore({ backing })
  const initialized = await store.initialize()
  if (initialized?.ok !== true || initialized.data?.durable !== true) {
    throw initialized?.errors?.[0] ?? new Error("Scenario persistence simulation initialization was not acknowledged")
  }
  return {
    ...store,
    backing,
    cleanup: async () => {
      backing.records.length = 0
      backing.factIds.clear()
    },
  }
}


function createEventPublisher() {
  const events = []
  return {
    events,
    publish: (event) => {
      events.push(event)
      return { ok: true }
    },
    flush: async () => ({
      ok: true,
      durable: true,
    }),
    flushWrites: async () => ({
      ok: true,
      durable: true,
    }),
  }
}

function createRuntimeCallbacks({ store }) {
  return createOperationalStateCallbacks({
    operationalStateStore: store,
    validateStrategySubmissionOwnership,
    recordExecutionFill,
    recordRecoveryCycleCompleted,
    recordRecoveryCycleNotCompleted,
    recordOrderSubmissionIntent,
    recordOrderSubmissionOutcome,
    recordOrderCancellationIntent,
    recordOrderCancellationOutcome,
    recordSafetyBlockerRaised,
    recordStrategyMarketControl,
  })
}

function createPortfolioWorkflowForRuntime({
    accountRuntime,
    callbacks,
  }) {
  return createConservativePortfolioWorkflow({
    sharedState: accountRuntime.state,
    evaluateStrategy: evaluateConservativeStrategy,
    logger: QUIET_LOGGER,
    onOperationalStateExecutionFill: callbacks.onOperationalStateExecutionFill,
    onOperationalStateRecoveryCycleCompleted: callbacks.onOperationalStateRecoveryCycleCompleted,
    onOperationalStateRecoveryCycleNotCompleted: callbacks.onOperationalStateRecoveryCycleNotCompleted,
  })
}

function createBrokerState({ providerIdentity }) {
  return createHarnessBroker({
    market: MARKET,
    baseAsset: BASE_ASSET,
    quoteAsset: QUOTE_ASSET,
    providerIdentity,
    suppliedMarketMetadata: MARKET_METADATA,
    marketMetadata: MARKET_METADATA,
    baseFreeBalance: "0",
    quoteFreeBalance: "1000",
    deferOrderSide: null,
    getAcknowledgedFills: () => [],
    getTerminalFills: () => [],
    now: () => NOW,
  })
}

function createEngine({ accountRuntime, workflow, brokerState, eventPublisher, callbacks, userDataState, accountSnapshotManagerRef }) {
  return composeHarvesterTradingEngine({
    createHarvesterTradingEngine: createHarvesterTradingEngineFactory,
    createLatestTransitionEvaluator,
    broker: brokerState.broker,
    conservativeStrategyPolicy,
    eventPublisher,
    appConfig: APP_CONFIG,
    getPortfolio: workflow.getPortfolio,
    getRecoveryLedger: workflow.getRecoveryLedger,
    getMarketMetadata: () => MARKET_METADATA,
    getAccountSnapshot: () => brokerState.accountSnapshot,
    getAdditionalTrackedBaseQuantity: () => [],
    getAdditionalTrackedQuoteCashFlow: () => [],
    updateTradingAccounting: workflow.updateTradingAccounting,
    completeRecoveryCycle: workflow.completeRecoveryCycle,
    isMarketPriceFresh: () => true,
    isMarketBookFresh: () => true,
    candleHistoryService: { getSnapshot: () => null },
    volatilityPairs: [],
    logger: QUIET_LOGGER,
    sharedAccountState: accountRuntime.state,
    recoveredState: {
      orderRegistry: accountRuntime.state.orderRegistry,
    },
    userDataState,
    accountSnapshotManagerRef,
    requireOperationalStateSubmissionDurability: true,
    ...callbacks,
  })
}

function createUserDataState() {
  return {
    ready: true,
    status: "READY",
    stopped: false,
    shutdownRequested: false,
    streamUnsafe: false,
    accountingFailed: false,
    requiresReconciliation: false,
    safetyHaltRequired: false,
    initialAccountSnapshotReady: true,
    recoveryTask: null,
    recoveryGeneration: 0,
    retryableRecoveryFailure: null,
    intakeStopped: false,
    eventSequence: 0,
    eventQueue: Promise.resolve(),
  }
}

function createApplicationUserDataEventHandler({ engine, workflow, userDataState }) {
  return createUserDataEventHandler({
    state: userDataState,
    getTradingEngine: () => engine,
    isTradingEnabled: () => true,
    isStopped: () => false,
    refreshAccountSnapshot: async () => ({ ok: true }),
    logger: QUIET_LOGGER,
    onUserDataEvent: async () => undefined,
    getPortfolio: workflow.getPortfolio,
    getRecoveryLedger: workflow.getRecoveryLedger,
    updatePortfolio: () => undefined,
    updateTradingAccounting: workflow.updateTradingAccounting,
    cancelOwnedBuysAfterAccountingFailure: async () => ({ ok: true }),
    resumeDeferredStrategyEvaluations: () => undefined,
  })
}

function createAppRuntime({ store }) {
  const providerIdentity = resolveBinanceProviderIdentity({
    tradingMode: "testnet",
    providerInstanceId: "dsr-ada-provider",
    accountId: "dsr-ada-account",
  })
  const accountRuntimeRegistry = createAccountRuntimeRegistry({
    providers: [
      {
        ...providerIdentity,
        environment: "testnet",
      },
    ],
  })
  const accountRuntime = accountRuntimeRegistry.get(providerIdentity.providerInstanceId)
  const callbacks = createRuntimeCallbacks({ store })
  const workflow = createPortfolioWorkflowForRuntime({
    accountRuntime,
    callbacks,
  })
  const brokerState = createBrokerState({ providerIdentity })
  const eventPublisher = createEventPublisher()
  const userDataState = createUserDataState()
  const accountSnapshotManagerRef = {
    current: {
      hasUnownedOpenOrdersForSymbol: () => false,
      observeExternalOrder: async () => ({
        ok: true,
        data: {
          observed: true,
        },
      }),
    },
  }
  const engine = createEngine({
    accountRuntime,
    workflow,
    brokerState,
    eventPublisher,
    callbacks,
    userDataState,
    accountSnapshotManagerRef,
  })
  const userDataEventHandler = createApplicationUserDataEventHandler({
    engine,
    workflow,
    userDataState,
  })
  return {
    engine,
    workflow,
    brokerState,
    store,
    eventPublisher,
    providerIdentity,
    userDataState,
    userDataEventHandler,
  }
}

function createBook({ bid, ask }) {
  return {
    symbol: MARKET.symbol,
    bestBidPrice: bid,
    bestBidQuantity: "1000",
    bestAskPrice: ask,
    bestAskQuantity: "1000",
    timestamp: NOW,
  }
}

async function publishMarket({ engine, price, bid, ask }) {
  await engine.processBookTicker({
    symbol: MARKET.symbol,
    bookTicker: createBook({
      bid,
      ask,
    }),
  })
  const result = await engine.processMarketPrice({
    symbol: MARKET.symbol,
    priceEvent: {
      symbol: MARKET.symbol,
      price,
      timestamp: NOW,
    },
  })
  if (result?.ok === false) {
    throw result.errors?.[0] ?? new Error("Production Conservative market evaluation failed")
  }
  return result
}

function createTerminalOrder({ order, executedAt }) {
  return new CanonicalOrder({
    clientOrderId: order.clientOrderId,
    brokerOrderId: order.brokerOrderId,
    providerInstanceId: order.providerInstanceId,
    providerType: order.providerType,
    accountId: order.accountId,
    market: order.market,
    side: order.side,
    type: order.type,
    limitPrice: order.limitPrice,
    originalQuantity: order.originalQuantity,
    executedQuantity: new Quantity({
      amount: order.originalQuantity.amount,
      asset: BASE_ASSET,
    }),
    status: "FILLED",
    createdAt: order.createdAt,
    acknowledgedAt: order.acknowledgedAt ?? executedAt,
    updatedAt: executedAt,
    completedAt: executedAt,
  })
}

function createFill({ order, tradeId, commissionAsset, commissionAmount, executedAt }) {
  const price = order.limitPrice.amount
  const quantity = order.originalQuantity.amount
  const quoteQuantity = multiplyDecimal({
    left: price,
    right: quantity,
  })
  return new Fill({
    tradeId,
    brokerOrderId: order.brokerOrderId,
    clientOrderId: order.clientOrderId,
    providerInstanceId: order.providerInstanceId,
    providerType: order.providerType,
    accountId: order.accountId,
    market: MARKET,
    side: order.side,
    price: new Money({
      amount: price,
      asset: QUOTE_ASSET,
    }),
    quantity: new Quantity({
      amount: quantity,
      asset: BASE_ASSET,
    }),
    quoteQuantity: new Money({
      amount: quoteQuantity,
      asset: QUOTE_ASSET,
    }),
    commissions: commissionAmount === "0"
      ? []
      : [new Commission({
          amount: new Money({
            amount: commissionAmount,
            asset: commissionAsset,
          }),
        })],
    commissionStatus: "COMPLETE",
    executedAt,
  })
}

async function deliverTerminalFill({ runtime, order, tradeId, commissionAsset, commissionAmount, executedAt }) {
  const fill = createFill({
    order,
    tradeId,
    commissionAsset,
    commissionAmount,
    executedAt,
  })
  runtime.userDataEventHandler({
    event: {
      eventType: "executionReport",
      executionType: "TRADE",
      executedOrder: createTerminalOrder({
        order,
        executedAt,
      }),
      fill,
    },
  })
  await runtime.userDataState.eventQueue
  if (runtime.userDataState.accountingFailed || runtime.userDataState.safetyHaltRequired) {
    throw new Error(`Production bootstrap user-data handler failed for ${tradeId}: ${runtime.userDataState.status}`)
  }
  return fill
}

function createAssertion({ name, actual, expected }) {
  return Object.freeze({
    name,
    passed: actual === expected,
    actual,
    expected,
  })
}

function createTraceStep({ id, source, label, outputs }) {
  return Object.freeze({
    id,
    kind: "production-application-flow",
    source,
    label,
    inputs: {},
    outputs,
  })
}

async function persistProcessStart({ store }) {
  const baseline = await recordConfigurationBaseline({
    operationalStateStore: store,
    appConfig: APP_CONFIG,
  })
  if (baseline?.ok !== true || baseline.data?.durable !== true) {
    throw baseline?.errors?.[0] ?? new Error("Scenario configuration baseline simulated commit was not acknowledged")
  }
  const result = await recordProcessStarted({
    operationalStateStore: store,
    configurationFingerprint: baseline.data.fingerprint,
    strategyName: baseline.data.strategyName,
    markets: baseline.data.markets,
    tradingEnabled: true,
  })
  if (result?.ok !== true || result.data?.durable !== true) {
    throw result?.errors?.[0] ?? new Error("Scenario process-start simulated commit was not acknowledged")
  }
}

function createBuyAdmissionDiagnostic({ runtime, buyEvaluation }) {
  return JSON.stringify({
    marketEvaluation: buyEvaluation?.data ?? buyEvaluation,
    pausedMarkets: runtime.engine.getPausedMarkets(),
    recoveryIntents: runtime.engine.getRecoveryIntents(),
    submittedOrders: runtime.brokerState.orders.map((order) => ({
      side: order.side,
      price: order.price,
      quantity: order.quantity,
    })),
    publishedEvents: runtime.eventPublisher.events.map((event) => ({
      name: event.name,
      data: event.data,
    })),
    accountSnapshot: runtime.brokerState.accountSnapshot,
  })
}

async function appendBuyFillTrace({ runtime, trace, buyFill }) {
  const records = await readOperationalStateRecords({ store: runtime.store })
  trace.push(createTraceStep({
    id: "ada-buy-ingested",
    source: "createUserDataEventHandler.processOrderUpdate",
    label: "Production user-data event workflow reconciled and accounted the BUY fill",
    outputs: {
      fillId: buyFill.id,
      fillFactCount: records.filter((record) =>
        record.factType === "EXECUTION_FILL_APPLIED").length,
      positionQuantity: runtime.workflow.getPortfolio().getPosition({
        marketId: MARKET.id,
        strategyId: StrategyId.COIN_GRABBER,
      }).baseQuantity.amount,
    },
  }))
}

async function executeBuyStage({
    runtime,
    trace,
    signal,
  }) {
  const buyEvaluation = await publishMarket({
    engine: runtime.engine,
    price: "0.1524",
    bid: "0.1523",
    ask: "0.1525",
  })
  const buyOrder = runtime.engine.getOrders().find((order) => order.side === "BUY")
  if (!buyOrder) {
    throw new Error(createBuyAdmissionDiagnostic({
      runtime,
      buyEvaluation,
    }))
  }
  trace.push(createTraceStep({
    id: "ada-buy-submitted",
    source: "createHarvesterTradingEngine.processMarketPrice",
    label: "Production engine evaluated ADA and submitted the BUY through the simulated broker",
    outputs: {
      clientOrderId: buyOrder.clientOrderId,
      brokerOrderId: buyOrder.brokerOrderId,
      price: buyOrder.limitPrice.amount,
      quantity: buyOrder.originalQuantity.amount,
      brokerSubmissionCount: runtime.brokerState.orders.filter((order) => order.side === "BUY").length,
    },
  }))
  const buyBaseCommission = multiplyDecimal({
    left: buyOrder.originalQuantity.amount,
    right: "0.001",
  })
  const buyFill = await deliverTerminalFill({
    runtime,
    order: buyOrder,
    tradeId: "dsr-ada-buy-fill",
    commissionAsset: BASE_ASSET,
    commissionAmount: buyBaseCommission,
    executedAt: NOW + 1,
  })
  await appendBuyFillTrace({
    runtime,
    trace,
    buyFill,
  })
  if (signal?.aborted) {
    throw new Error("Scenario worker was cancelled")
  }
  return {
    buyOrder,
    buyFill,
  }
}

async function submitRecoverySell({
    runtime,
    trace,
  }) {
  await publishMarket({
    engine: runtime.engine,
    price: "0.16",
    bid: "0.1531",
    ask: "0.1533",
  })
  const sellOrder = runtime.engine.getOrders().find((order) => order.side === "SELL")
  if (!sellOrder) {
    throw new Error("Production Conservative engine did not submit the recovery SELL after the ADA BUY fill")
  }
  trace.push(createTraceStep({
    id: "ada-recovery-sell-submitted",
    source: "createHarvesterTradingEngine.processMarketPrice",
    label: "Production Conservative evaluator and order orchestration submitted the recovery SELL",
    outputs: {
      clientOrderId: sellOrder.clientOrderId,
      brokerOrderId: sellOrder.brokerOrderId,
      price: sellOrder.limitPrice.amount,
      quantity: sellOrder.originalQuantity.amount,
      brokerSubmissionCount: runtime.brokerState.orders.filter((order) => order.side === "SELL").length,
    },
  }))
  return sellOrder
}

async function ingestRecoverySellFill({
    runtime,
    trace,
    sellOrder,
  }) {
  const sellGross = multiplyDecimal({
    left: sellOrder.limitPrice.amount,
    right: sellOrder.originalQuantity.amount,
  })
  const sellQuoteCommission = multiplyDecimal({
    left: sellGross,
    right: "0.001",
  })
  const sellFill = await deliverTerminalFill({
    runtime,
    order: sellOrder,
    tradeId: "dsr-ada-recovery-sell-fill",
    commissionAsset: QUOTE_ASSET,
    commissionAmount: sellQuoteCommission,
    executedAt: NOW + 2,
  })
  const records = await readOperationalStateRecords({ store: runtime.store })
  trace.push(createTraceStep({
    id: "ada-recovery-sell-ingested",
    source: "createUserDataEventHandler.processOrderUpdate",
    label: "Production terminal SELL reconciliation, accounting, completion gate, and production completion recorder ran and the simulated store accepted the commit",
    outputs: {
      fillId: sellFill.id,
      completionFactCount: records.filter((record) =>
        record.factType === "RECOVERY_CYCLE_COMPLETED").length,
      activeOrders: runtime.engine.getActiveOrders().length,
      activePositionQuantity: runtime.workflow.getPortfolio().getPosition({
        marketId: MARKET.id,
        strategyId: StrategyId.COIN_GRABBER,
      }).baseQuantity.amount,
      freePositionQuantity: runtime.workflow.getPortfolio().getPosition({
        marketId: MARKET.id,
        strategyId: StrategyId.COIN_GRABBER,
      }).freeBaseQuantity.amount,
    },
  }))
  trace.push(createTraceStep({
    id: "ada-bootstrap-user-data-reevaluation",
    source: "createUserDataEventHandler.finalizeUserDataEvent",
    label: "Production bootstrap finalizer re-evaluated the market after the terminal SELL and ran the residual dust completion gate",
    outputs: {
      completionFactCount: records.filter((record) =>
        record.factType === "RECOVERY_CYCLE_COMPLETED").length,
      activePositionQuantity: runtime.workflow.getPortfolio().getPosition({
        marketId: MARKET.id,
        strategyId: StrategyId.COIN_GRABBER,
      }).baseQuantity.amount,
      freePositionQuantity: runtime.workflow.getPortfolio().getPosition({
        marketId: MARKET.id,
        strategyId: StrategyId.COIN_GRABBER,
      }).freeBaseQuantity.amount,
    },
  }))
  return sellFill
}

async function executeSellStage({
    runtime,
    trace,
    signal,
  }) {
  if (signal?.aborted) {
    throw new Error("Scenario worker was cancelled")
  }
  const sellOrder = await submitRecoverySell({
    runtime,
    trace,
  })
  const sellFill = await ingestRecoverySellFill({
    runtime,
    trace,
    sellOrder,
  })
  return {
    sellOrder,
    sellFill,
  }
}

function createScenarioExpected() {
  return {
    buySubmissionCount: 1,
    sellSubmissionCount: 1,
    simulatedCommittedFillFactCount: 2,
    simulatedCommittedCompletionFactCount: 1,
    projectedCompletedCycleCountFromFreshProjection: 1,
    activeQuantityAfterCompletion: "0",
    freeQuantityAfterCompletion: "0.1",
    completionFactDustStatus: "EXCHANGE_CONSTRAINED_DUST",
    completionFactDustReason: "MIN_NOTIONAL",
    completionFactDustQuantity: "0.1",
    independentProfitMeetsMinProfit: true,
    completionFactContainsBothFills: true,
    recoverySellStrategyId: StrategyId.COIN_GRABBER,
    recoverySellPurpose: "RECOVERY_SELL",
    recoverySellHasPositionOwnership: true,
    recoverySellHasLprCycleId: false,
  }
}

function createScenarioCycleAssertions({
      actual,
      expected,
    }) {
  return [
    createAssertion({
      name: "Production Harvester composition submits exactly one ADA BUY",
      actual: actual.buySubmissionCount,
      expected: expected.buySubmissionCount,
    }),
    createAssertion({
      name: "Production Harvester composition submits exactly one recovery SELL",
      actual: actual.sellSubmissionCount,
      expected: expected.sellSubmissionCount,
    }),
    createAssertion({
      name: "Conservative recovery SELL retains Conservative strategy ownership",
      actual: actual.recoverySellStrategyId,
      expected: expected.recoverySellStrategyId,
    }),
    createAssertion({
      name: "Conservative recovery SELL uses the RECOVERY_SELL order purpose",
      actual: actual.recoverySellPurpose,
      expected: expected.recoverySellPurpose,
    }),
    createAssertion({
      name: "Conservative recovery SELL retains its Position identity without an LPR cycle",
      actual: actual.recoverySellHasPositionOwnership && !actual.recoverySellHasLprCycleId,
      expected: expected.recoverySellHasPositionOwnership && !expected.recoverySellHasLprCycleId,
    }),
    createAssertion({
      name: "Production Portfolio workflow resets active recovery quantity after completion",
      actual: actual.activeQuantityAfterCompletion,
      expected: expected.activeQuantityAfterCompletion,
    }),
    createAssertion({
      name: "Production completion retains the validated 0.1 ADA dust as free quantity",
      actual: actual.freeQuantityAfterCompletion,
      expected: expected.freeQuantityAfterCompletion,
    }),
  ]
}

function createScenarioDurabilityAssertions({
      actual,
      expected,
    }) {
  return [
    createAssertion({
      name: "Both exchange fills are durably recorded through recordExecutionFill",
      actual: actual.simulatedCommittedFillFactCount,
      expected: expected.simulatedCommittedFillFactCount,
    }),
    createAssertion({
      name: "Recovery completion is durably recorded exactly once",
      actual: actual.simulatedCommittedCompletionFactCount,
      expected: expected.simulatedCommittedCompletionFactCount,
    }),
    createAssertion({
      name: "A fresh operational-state projection from a fresh read of simulated committed facts retains the completed ADA cycle",
      actual: actual.projectedCompletedCycleCountFromFreshProjection,
      expected: expected.projectedCompletedCycleCountFromFreshProjection,
    }),
  ]
}

function createScenarioDustAssertions({ actual, expected }) {
  const disposition = actual.productionCompletionFactInventoryDisposition
  return [
    createAssertion({
      name: "Production completion classifies residual as exchange-constrained dust",
      actual: disposition?.status ?? null,
      expected: expected.completionFactDustStatus,
    }),
    createAssertion({
      name: "Production completion identifies MIN_NOTIONAL as the limiting filter",
      actual: disposition?.reason ?? null,
      expected: expected.completionFactDustReason,
    }),
    createAssertion({
      name: "Production completion retains exactly the residual 0.1 ADA",
      actual: disposition?.quantity ?? null,
      expected: expected.completionFactDustQuantity,
    }),
  ]
}

function createScenarioProfitAssertions({ actual, expected, buyFill, sellFill, completionFact }) {
  const independentProfit = actual.independentlyCalculatedNetProfit
  const hasBothFillIds = completionFact?.data.appliedFillIds?.length === 2 &&
    completionFact.data.appliedFillIds.includes(buyFill.id) &&
    completionFact.data.appliedFillIds.includes(sellFill.id)
  return [
    createAssertion({
      name: "Independent BUY/SELL fill oracle meets minProfit",
      actual: compareDecimal({
        left: independentProfit,
        right: MIN_PROFIT,
      }) >= 0,
      expected: expected.independentProfitMeetsMinProfit,
    }),
    createAssertion({
      name: "Durable completion fact references both canonical execution fills",
      actual: hasBothFillIds,
      expected: expected.completionFactContainsBothFills,
    }),
    createAssertion({
      name: "Durable completion profit matches the independent fill oracle",
      actual: compareDecimal({
        left: completionFact?.data.realizedNetProfit ?? "0",
        right: independentProfit,
      }) === 0,
      expected: true,
    }),
  ]
}

function resolveRecoverySellOwnership({ records } = {}) {
  const sellIntent = records.find((record) =>
    record.factType === "ORDER_SUBMISSION_INTENT" && record.data?.order?.side === "SELL")
  const ownership = sellIntent?.data?.ownership
  return {
    recoverySellStrategyId: ownership?.strategyId ?? null,
    recoverySellPurpose: sellIntent?.data?.purpose ?? null,
    recoverySellHasPositionOwnership:
      typeof ownership?.positionId === "string" && ownership.positionId.length > 0,
    recoverySellHasLprCycleId: ownership?.cycleId !== undefined,
  }
}

function createScenarioActual({ runtime, records, projectedCycles, independentNetProfit, simulatedStoreVerified }) {
  const completionFacts = records.filter((record) => record.factType === "RECOVERY_CYCLE_COMPLETED")
  const fillFacts = records.filter((record) => record.factType === "EXECUTION_FILL_APPLIED")
  const recoverySellOwnership = resolveRecoverySellOwnership({ records })
  const position = runtime.workflow.getPortfolio().getPosition({
    marketId: MARKET.id,
    strategyId: StrategyId.COIN_GRABBER,
  })
  return {
    buySubmissionCount: runtime.brokerState.orders.filter((order) => order.side === "BUY").length,
    sellSubmissionCount: runtime.brokerState.orders.filter((order) => order.side === "SELL").length,
    ...recoverySellOwnership,
    simulatedCommittedFillFactCount: fillFacts.length,
    simulatedCommittedCompletionFactCount: completionFacts.length,
    projectedCompletedCycleCountFromFreshProjection: projectedCycles.length,
    simulatedStoreVerified,
    independentlyCalculatedNetProfit: independentNetProfit,
    activeQuantityAfterCompletion: position.baseQuantity.amount,
    freeQuantityAfterCompletion: position.freeBaseQuantity.amount,
    productionCompletionFactProfit: completionFacts[0]?.data.realizedNetProfit ?? null,
    productionCompletionFactInventoryDisposition: completionFacts[0]?.data.inventoryDisposition ?? null,
    productionCompletionFactFillIds: completionFacts[0]?.data.appliedFillIds ?? [],
    completionFacts,
  }
}

function appendRestartProjectionTrace({
    trace,
    projected,
    projectedCycles,
  }) {
  trace.push(createTraceStep({
    id: "ada-restart-projection",
    source: "projectHarvesterOperationalState",
    label: "A fresh production operational-state projection reconstructed the completed recovery-cycle evidence",
    outputs: {
      source: projected.data.source,
      candidateOnly: projected.data.candidateOnly,
      recoveryCycles: projectedCycles,
    },
  }))
}

function createScenarioPayload({ runId, scenarioId, actual, expected, assertions, trace }) {
  const output = { ...actual }
  delete output.completionFacts
  return Object.freeze({
    runId,
    strategyId: "CG-conservative",
    scenarioId,
    scenarioName: "ADA recovery BUY-to-SELL cycle completes through production Harvester orchestration and remains in simulated-fact projection",
    input: Object.freeze({}),
    output: Object.freeze(output),
    expected: Object.freeze(expected),
    assertions: Object.freeze(assertions),
    passed: assertions.every((assertion) => assertion.passed),
    trace: Object.freeze(trace),
    diagnostics: Object.freeze([]),
    source: "production-harvester-composition-and-operational-state-projection",
  })
}

async function calculateCompletionProjection({ store, buyFill, sellFill }) {
  const sellQuoteCommission = multiplyDecimal({
    left: sellFill.quoteQuantity.amount,
    right: "0.001",
  })
  const netSellProceeds = subtractDecimal({
    left: sellFill.quoteQuantity.amount,
    right: sellQuoteCommission,
  })
  const independentNetProfit = subtractDecimal({
    left: netSellProceeds,
    right: buyFill.quoteQuantity.amount,
  })
  const records = await readOperationalStateRecords({ store })
  const verified = await store.verify()
  if (verified?.ok !== true || verified.data?.valid !== true) {
    throw verified?.errors?.[0] ?? new Error("Scenario persistence simulation verification failed")
  }
  const restartedStore = createScenarioOperationalStateStore({ backing: store.backing })
  const restartedRecords = await readOperationalStateRecords({ store: restartedStore })
  const projected = projectHarvesterOperationalState({
    records: restartedRecords,
    validateStrategySubmissionOwnership,
    strategyProjectors,
  })
  if (projected?.ok !== true) {
    throw projected?.errors?.[0] ?? new Error("Fresh production projection rejected the ADA recovery facts")
  }
  return {
    projected,
    projectedCycles: projected.data.recoveryCycles,
    independentNetProfit,
    records,
    restartedRecords,
    simulatedStoreVerified: verified.data.valid,
  }
}

function appendSimulatedFactTrace({ trace, actual, buyFill, sellFill, completionFact }) {
  if (actual.simulatedCommittedFillFactCount > 0) {
    trace.push(createTraceStep({
      id: "ada-fill-facts-simulated-commit",
      source: "recordExecutionFill",
      label: "Production accounting callbacks submitted the canonical BUY and SELL facts to the run-local simulated store",
      outputs: {
        fillFactCount: actual.simulatedCommittedFillFactCount,
        fillIds: [buyFill.id, sellFill.id],
      },
    }))
  }
  if (completionFact) {
    trace.push(createTraceStep({
      id: "ada-completion-fact-simulated-commit",
      source: "recordRecoveryCycleCompleted",
      label: "Production completion callback submitted the accepted recovery cycle to the run-local simulated store",
      outputs: {
        completionFactCount: actual.simulatedCommittedCompletionFactCount,
        cycleId: completionFact.data.cycleId ?? null,
        appliedFillIds: actual.productionCompletionFactFillIds,
        realizedNetProfit: actual.productionCompletionFactProfit,
      },
    }))
  }
}

function createScenarioAssertions({ actual, expected, buyFill, sellFill, completionFact }) {
  return [
    ...createScenarioCycleAssertions({
      actual,
      expected,
    }),
    ...createScenarioDurabilityAssertions({
      actual,
      expected,
    }),
    ...createScenarioDustAssertions({
      actual,
      expected,
    }),
    ...createScenarioProfitAssertions({
      actual,
      expected,
      buyFill,
      sellFill,
      completionFact,
    }),
  ]
}

async function createScenarioResult({ runId, scenarioId, runtime, store, trace, buyFill, sellFill }) {
  const projection = await calculateCompletionProjection({
    store,
    buyFill,
    sellFill,
  })
  const actual = createScenarioActual({
    runtime,
    records: projection.restartedRecords,
    projectedCycles: projection.projectedCycles,
    simulatedStoreVerified: projection.simulatedStoreVerified,
    independentNetProfit: projection.independentNetProfit,
  })
  const expected = createScenarioExpected()
  const [completionFact] = actual.completionFacts
  appendSimulatedFactTrace({
    trace,
    actual,
    buyFill,
    sellFill,
    completionFact,
  })
  const assertions = createScenarioAssertions({
    actual,
    expected,
    buyFill,
    sellFill,
    completionFact,
  })
  appendRestartProjectionTrace({
    trace,
    projected: projection.projected,
    projectedCycles: projection.projectedCycles,
  })
  return createScenarioPayload({
    runId,
    scenarioId,
    actual,
    expected,
    assertions,
    trace,
  })
}

export async function executeAdaFullRecoveryCycleScenario({ runId, scenarioId, signal }) {
  if (signal?.aborted) {
    throw new Error("Scenario worker was cancelled")
  }
  const store = await createScenarioRunStore()
  try {
    await persistProcessStart({ store })
    const runtime = createAppRuntime({ store })
    const trace = []
    const { buyFill } = await executeBuyStage({
      runtime,
      trace,
      signal,
    })
    const { sellFill } = await executeSellStage({
      runtime,
      trace,
      signal,
    })
    return await createScenarioResult({
      runId,
      scenarioId,
      runtime,
      store,
      trace,
      buyFill,
      sellFill,
    })
  } finally {
    await store.cleanup()
  }
}
