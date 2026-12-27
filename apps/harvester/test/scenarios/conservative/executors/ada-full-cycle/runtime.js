import { BASE_ASSET, QUOTE_ASSET, MARKET, NOW, validateStrategySubmissionOwnership, MARKET_METADATA, APP_CONFIG, QUIET_LOGGER, conservativeStrategyPolicy, evaluateConservativeStrategy, recordRecoveryCycleCompleted, recordRecoveryCycleNotCompleted, createHarvesterTradingEngineFactory, resolveBinanceProviderIdentity, createAccountRuntimeRegistry, createConservativePortfolioWorkflow, createHarnessBroker, createOperationalStateCallbacks, composeHarvesterTradingEngine, createLatestTransitionEvaluator, createUserDataEventHandler, recordExecutionFill, recordOrderSubmissionIntent, recordOrderSubmissionOutcome, recordOrderCancellationIntent, recordOrderCancellationOutcome, recordSafetyBlockerRaised, recordStrategyMarketControl, canonicalStringifyOperationalStateValue, digestOperationalStateRecord, normalizeOperationalStateRecordedAt } from "./shared.js"

export function verifyScenarioOperationalStateBacking({ records }) {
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

export function createScenarioOperationalStateAppender({ backing, runtimeSessionId, now }) {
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

export function createScenarioOperationalStateStoreVerifier({ backing }) {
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

export function createScenarioOperationalStateStore({ backing }) {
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

export async function readOperationalStateRecords({ store }) {
  const result = await store.readAll()
  if (result?.ok !== true || result.data?.durableWriteSupported !== true) {
    throw result?.errors?.[0] ?? new Error("Scenario persistence simulation read failed")
  }
  return result.data.records
}

export async function createScenarioRunStore() {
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

export function createEventPublisher() {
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

export function createRuntimeCallbacks({ store }) {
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

export function createPortfolioWorkflowForRuntime({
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

export function createBrokerState({ providerIdentity }) {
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

export function createEngine({ accountRuntime, workflow, brokerState, eventPublisher, callbacks, userDataState, accountSnapshotManagerRef }) {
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

export function createUserDataState() {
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

export function createApplicationUserDataEventHandler({ engine, workflow, userDataState }) {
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

export function createAppRuntime({ store }) {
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
