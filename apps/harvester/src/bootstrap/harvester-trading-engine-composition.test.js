import nodeTest from "node:test"
import assert from "node:assert/strict"
import {
  assertLegacyPositionReducerRuntimeAcceptance,
  assertAggressiveRuntimeAcceptance,
  assertLegacyPositionReducerEvaluatorConfigured,
  getHarvesterAccountSafetyBlocker,
  createHarvesterTradingEngine,
} from "./harvester-trading-engine-composition.js"
import { OrderRegistry } from "../domain/orders/order-registry.js"

const test = (...args) => nodeTest(
  `[harvester-trading-engine-composition.test.js] ${args[0]}`,
  ...args.slice(1),
)

test("rejects configured Legacy Position Reducer routes before runtime acceptance", () => {
  assert.throws(
    () => assertLegacyPositionReducerRuntimeAcceptance({
      legacyPositionReducerPairs: {
        BTCUSDT: {},
      },
      acceptanceComplete: false,
    }),
    /LPR-4 integration and LPR-5 offline lifecycle acceptance/,
    "Configured Legacy Position Reducer routes must stay disabled until their acceptance gates are complete.",
  )
})

test("requires a production evaluator for configured Legacy Position Reducer routes", () => {
  assert.throws(
    () => assertLegacyPositionReducerEvaluatorConfigured({
      legacyPositionReducerPairs: {
        BTCUSDT: {},
      },
      evaluateLegacyPositionReducerTransition: null,
    }),
    /production transition evaluator/,
    "Legacy Position Reducer configuration must fail before broker connection when its evaluator is absent.",
  )
})


test("preserves the live account OrderRegistry accessor in the Conservative engine state", () => {
  let accountOrderRegistry = OrderRegistry.empty()
  const recoveredState = {}
  Object.defineProperty(recoveredState, "orderRegistry", {
    enumerable: true,
    get: () => accountOrderRegistry,
    set: (value) => {
      accountOrderRegistry = value
    },
  })

  const engineOptions = createHarvesterTradingEngine({
    createHarvesterTradingEngine: (options) => options,
    recoveredState,
    candleHistoryService: {
      getSnapshot: () => undefined,
    },
    userDataState: {
      ready: true,
    },
    accountSnapshotManagerRef: {
      current: {
        hasUnownedOpenOrdersForSymbol: () => false,
      },
    },
  })

  const replacementFromAccount = OrderRegistry.empty()
  recoveredState.orderRegistry = replacementFromAccount
  assert.equal(
    engineOptions.initialState.orderRegistry,
    replacementFromAccount,
    "Engine recovery state must read the current account registry, not a startup snapshot.",
  )

  const replacementFromEngine = OrderRegistry.empty()
  engineOptions.initialState.orderRegistry = replacementFromEngine
  assert.equal(
    recoveredState.orderRegistry,
    replacementFromEngine,
    "Engine registry replacement must update the same account-scoped registry used by RS accounting.",
  )
})

test("forwards the public LPR action-authorizer factory into the Conservative engine composition", () => {
  const createLegacyPositionReducerActionAuthorizer = () => () => ({ ok: true })
  const engineOptions = createHarvesterTradingEngine({
    createHarvesterTradingEngine: (options) => options,
    createLegacyPositionReducerActionAuthorizer,
    recoveredState: {},
    candleHistoryService: { getSnapshot: () => undefined },
    userDataState: { ready: true },
    accountSnapshotManagerRef: { current: { hasUnownedOpenOrdersForSymbol: () => false } },
  })
  assert.equal(engineOptions.createLegacyPositionReducerActionAuthorizer, createLegacyPositionReducerActionAuthorizer)
})

test("forwards the startup LPR diagnostic logger and WARN-promotion flag through engine composition", () => {
  const legacyPositionReducerLogger = {
    debug() {},
    warn() {},
  }
  const engineOptions = createHarvesterTradingEngine({
    createHarvesterTradingEngine: (options) => options,
    legacyPositionReducerLogger,
    debugLprSellOrder: true,
    promoteLprSellOrderTraceToWarn: true,
    recoveredState: {},
    candleHistoryService: { getSnapshot: () => undefined },
    userDataState: { ready: true },
    accountSnapshotManagerRef: { current: { hasUnownedOpenOrdersForSymbol: () => false } },
  })

  assert.equal(engineOptions.legacyPositionReducerLogger, legacyPositionReducerLogger)
  assert.equal(engineOptions.debugLprSellOrder, true)
  assert.equal(engineOptions.promoteLprSellOrderTraceToWarn, true)
})

test("forwards the public LPR order-submitter factory into the Conservative engine composition", () => {
  const createLegacyPositionReducerOrderSubmitter = () => async () => ({ ok: true })
  const engineOptions = createHarvesterTradingEngine({
    createHarvesterTradingEngine: (options) => options,
    createLegacyPositionReducerOrderSubmitter,
    recoveredState: {},
    candleHistoryService: { getSnapshot: () => undefined },
    userDataState: { ready: true },
    accountSnapshotManagerRef: { current: { hasUnownedOpenOrdersForSymbol: () => false } },
  })
  assert.equal(engineOptions.createLegacyPositionReducerOrderSubmitter, createLegacyPositionReducerOrderSubmitter)
})

test("does not compose a volatility snapshot capability when candle history is unavailable", () => {
  const engineOptions = createHarvesterTradingEngine({
    createHarvesterTradingEngine: (options) => options,
    recoveredState: {},
    userDataState: {
      ready: true,
    },
    accountSnapshotManagerRef: {
      current: {
        hasUnownedOpenOrdersForSymbol: () => false,
      },
    },
  })

  assert.equal(
    engineOptions.getVolatilityData,
    undefined,
    "Without a candle-history service the engine must not advertise volatility protection as an available runtime capability.",
  )
})

test("composes the volatility snapshot reader from the available candle-history service", () => {
  const snapshots = []
  const candleHistoryService = {
    getSnapshot: ({ symbol }) => {
      snapshots.push(symbol)
      return { status: { isReady: true } }
    },
  }
  const engineOptions = createHarvesterTradingEngine({
    createHarvesterTradingEngine: (options) => options,
    recoveredState: {},
    candleHistoryService,
    userDataState: {
      ready: true,
    },
    accountSnapshotManagerRef: {
      current: {
        hasUnownedOpenOrdersForSymbol: () => false,
      },
    },
  })

  assert.deepEqual(
    engineOptions.getVolatilityData({ symbol: "DOGEUSDT" }),
    { status: { isReady: true } },
  )
  assert.deepEqual(snapshots, ["DOGEUSDT"])
})

test("forwards the injected runtime clock to the Conservative engine", () => {
  const now = () => 1_800_000_000_000
  const engineOptions = createHarvesterTradingEngine({
    createHarvesterTradingEngine: (options) => options,
    recoveredState: {},
    now,
    candleHistoryService: {
      getSnapshot: () => undefined,
    },
    userDataState: {
      ready: true,
    },
    accountSnapshotManagerRef: {
      current: {
        hasUnownedOpenOrdersForSymbol: () => false,
      },
    },
  })

  assert.equal(
    engineOptions.now,
    now,
    "Order lifecycle timestamps must use the same injected clock as broker events and scenario execution.",
  )
})

test("preserves account-wide reconciliation blockers", () => {
  const blocker = getHarvesterAccountSafetyBlocker({
    userDataState: {
      accountingFailed: true,
    },
  })

  assert.deepEqual(
    blocker,
    {
      scope: "ACCOUNT",
      reason: "USER_DATA_RECONCILIATION_REQUIRED",
      blockerId: null,
    },
    "A failed account reconciliation must continue to block the account independently of strategy-specific STOP state.",
  )
})


test("forwards the GC accounting workflow into the composed trading engine", () => {
  const updateAggressiveTradingAccounting = async () => ({ ok: true })
  const transitionAggressiveGridState = async () => ({})
  const engine = createHarvesterTradingEngine({
    createHarvesterTradingEngine: (options) => options,
    updateAggressiveTradingAccounting,
    transitionAggressiveGridState,
    userDataState: {
      ready: true,
    },
    accountSnapshotManagerRef: {
      current: {
        hasUnownedOpenOrdersForSymbol: () => false,
      },
    },
    candleHistoryService: {
      getSnapshot: () => undefined,
    },
    recoveredState: {
      orderRegistry: {},
      journalFills: [],
      pausedMarkets: new Set(),
      durablePausedMarkets: new Set(),
      recoveryManagedPausedMarkets: new Set(),
      recoveryManagedCancellationClientOrderIds: new Set(),
      unrequestedTerminalOrderClientIds: new Set(),
      replacementIntents: new Map(),
      trailingBuyRepriceIntents: new Map(),
      completedOrderClientIds: new Set(),
      trailingBuySymbols: new Set(),
    },
    logger: {},
  })

  assert.equal(engine.updateAggressiveTradingAccounting, updateAggressiveTradingAccounting)
  assert.equal(engine.transitionAggressiveGridState, transitionAggressiveGridState)
})


test("rejects configured GC routes before independent runtime and DSR acceptance", () => {
  assert.throws(() => assertAggressiveRuntimeAcceptance({
    aggressivePairs: {
      BTCUSDT: {
        enabled: true,
      },
    },
    acceptanceComplete: false,
  }), /GC-aggressive remains disabled/)
})

test("allows GC composition only after explicit acceptance", () => {
  assert.doesNotThrow(() => assertAggressiveRuntimeAcceptance({
    aggressivePairs: {
      BTCUSDT: {
        enabled: true,
      },
    },
    acceptanceComplete: true,
  }))
  assert.doesNotThrow(() => assertAggressiveRuntimeAcceptance({
    aggressivePairs: {},
    acceptanceComplete: false,
  }))
})

test("blocks the composed trading engine before broker composition when GC acceptance is incomplete", () => {
  let engineCreated = false
  assert.throws(() => createHarvesterTradingEngine({
    createHarvesterTradingEngine: () => {
      engineCreated = true
      return {}
    },
    aggressivePairs: {
      BTCUSDT: {
        enabled: true,
      },
    },
    aggressiveAcceptanceComplete: false,
  }), /GC-aggressive remains disabled/)
  assert.equal(engineCreated, false)
})

test("preserves the injected strategy pause notification callback", async () => {
  let notifiedPause = null
  const engine = createHarvesterTradingEngine({
    createHarvesterTradingEngine: (options) => options,
    onPause: async (pause) => {
      notifiedPause = pause
    },
    recoveredState: {},
    candleHistoryService: { getSnapshot: () => undefined },
    userDataState: { ready: true },
    accountSnapshotManagerRef: { current: { hasUnownedOpenOrdersForSymbol: () => false } },
    logger: {},
  })

  const pause = {
    symbol: "DOGEUSDT",
    reason: "STRATEGY_EVALUATION_FAILED",
    error: new Error("forced strategy evaluation failure"),
  }
  await engine.onPause(pause)
  assert.equal(notifiedPause, pause)
})
