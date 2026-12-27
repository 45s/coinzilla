import assert from "node:assert/strict"
import test from "node:test"
import {
  createHarvesterTradingEngine,
  createHarvesterTradingEngineDependencies,
  validateLegacyPositionReducerCancellationScope,
} from "../shared/bootstrap/create-harvester-trading-engine.js"
import { StrategyId } from "../shared/domain/strategy-ids.js"

test("builds strategy loggers before validating a shared logger-backed engine composition", () => {
  assert.throws(
    () => createHarvesterTradingEngine({
      logger: {},
    }),
    /strategyPolicy must provide/,
    "A shared logger is wrapped for each strategy before the required strategy policy validation runs.",
  )
})

test("keeps strategy logging optional when the engine has no shared logger", () => {
  assert.throws(
    () => createHarvesterTradingEngine({}),
    /strategyPolicy must provide/,
    "An engine without a shared logger must still reach the same required strategy policy validation.",
  )
})

test("accepts the canonical LPR evaluator input path before validating the rest of the composition", () => {
  assert.throws(
    () => createHarvesterTradingEngine({
      legacyPositionReducerPairs: {
        BTCUSDT: {},
      },
      evaluateLegacyPositionReducerTransition: () => ({
        ok: true,
      }),
      logger: {},
    }),
    /strategyPolicy must provide/,
    "A supplied canonical LPR evaluator must be selected without requiring a historical evaluator alias.",
  )
})


test("composes the configured LPR runtime dispatch when no transition evaluator is injected", () => {
  assert.throws(
    () => createHarvesterTradingEngine({
      legacyPositionReducerPairs: {
        ADAUSDT: {},
      },
      legacyPositionReducerWorkflow: {
        getTransitionSnapshot: () => ({}),
      },
      legacyPositionReducerStopWorkflow: {
        getState: () => ({}),
        latch: async () => ({
          ok: true,
          data: {
            durable: true,
          },
        }),
      },
      getLegacyPositionReducerMarketMetadata: () => ({}),
      getAccountSnapshot: () => ({}),
      logger: {},
    }),
    /strategyPolicy must provide/,
    "Configured LPR markets without an injected evaluator must compose the public runtime-dispatch fallback before shared engine validation.",
  )
})

test("does not apply the LPR cancellation ownership guard to other strategies", async () => {
  const pauses = []
  const result = await validateLegacyPositionReducerCancellationScope({
    context: {
      pause: async (input) => pauses.push(input),
    },
    symbol: "ADAUSDT",
    strategyId: StrategyId.COIN_GRABBER,
  })
  assert.equal(
    result,
    undefined,
    "A Conservative recovery SELL must not be subjected to the LPR Position/cycle cancellation guard.",
  )
  assert.equal(
    pauses.length,
    0,
    "A non-LPR cancellation must not trigger an LPR safety pause.",
  )
})

test("fails closed when LPR recovery cancellation lacks cycle ownership", async () => {
  const pauses = []
  const result = await validateLegacyPositionReducerCancellationScope({
    context: {
      pause: async (input) => pauses.push(input),
    },
    symbol: "ADAUSDT",
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    positionId: "position-1",
  })
  assert.equal(
    result.ok,
    false,
    "An LPR cancellation without complete Position and cycle identity must be rejected.",
  )
  assert.equal(
    pauses.length,
    1,
    "An incomplete LPR cancellation identity must durably enter the strategy pause workflow.",
  )
  assert.equal(
    pauses[0].reason,
    "LEGACY_POSITION_REDUCER_RECOVERY_SELL_CANCELLATION_OWNERSHIP_UNAVAILABLE",
    "The pause must identify the missing LPR cancellation ownership.",
  )
})

test("accepts LPR recovery cancellation with complete Position and cycle ownership", async () => {
  const pauses = []
  const result = await validateLegacyPositionReducerCancellationScope({
    context: {
      pause: async (input) => pauses.push(input),
    },
    symbol: "ADAUSDT",
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    positionId: "position-1",
    cycleId: "cycle-1",
  })
  assert.equal(
    result,
    undefined,
    "A cancellation scoped to a canonical LPR Position and cycle must pass the composition guard.",
  )
  assert.equal(
    pauses.length,
    0,
    "Complete LPR cancellation ownership must not pause the strategy.",
  )
})


test("provides fail-closed defaults for optional account and market capabilities", () => {
  const dependencies = createHarvesterTradingEngineDependencies()

  assert.deepEqual(
    dependencies.getAdditionalTrackedBaseQuantity({ symbol: "ADAUSDT" }),
    [],
    "Missing strategy-specific base reservations must default to an empty contribution.",
  )
  assert.deepEqual(
    dependencies.getAdditionalTrackedQuoteCashFlow({ symbol: "ADAUSDT" }),
    [],
    "Missing strategy-specific quote cash flow must default to an empty contribution.",
  )
  assert.equal(
    dependencies.hasUnownedOpenOrdersForSymbol({ symbol: "ADAUSDT" }),
    false,
    "Missing external-order observations must not invent unowned open orders.",
  )
  assert.equal(
    dependencies.isMarketBookFresh({ symbol: "ADAUSDT" }),
    false,
    "Missing market-book freshness must remain fail-closed.",
  )
})

test("keeps LPR decision diagnostics at DEBUG by default without WARN promotion", () => {
  const dependencies = createHarvesterTradingEngineDependencies({
    options: {},
  })
  assert.equal(Object.hasOwn(dependencies, "debugLprSellOrder"), false,
    "LPR diagnostics must be unconditional and must not expose an environment-controlled opt-in.")
})


function createLprShutdownOrder() {
  return {
    clientOrderId: "lpr-sell",
    brokerOrderId: "exchange-lpr-sell",
    side: "SELL",
    status: "OPEN",
    type: "LIMIT_MAKER",
    originalQuantity: { amount: "9" },
    executedQuantity: { amount: "0" },
    limitPrice: { amount: "12" },
    market: {
      id: "market-ada",
      symbol: "ADAUSDT",
    },
  }
}

function createLprShutdownSellPlanResult() {
  return {
    ok: true,
    data: {
      snapshot: {
        cycleState: {
          positionId: "lpr-position",
          cycleId: "lpr-cycle",
        },
        recoveryPosition: {
          positionId: "lpr-position",
          quantity: "9",
        },
        activeOrders: [{
          clientOrderId: "lpr-sell",
          brokerOrderId: "exchange-lpr-sell",
          market: {
            id: "market-ada",
            symbol: "ADAUSDT",
          },
          side: "SELL",
          status: "OPEN",
          type: "LIMIT_MAKER",
          originalQuantity: { amount: "9" },
          executedQuantity: { amount: "0" },
          limitPrice: { amount: "12" },
          ownership: {
            strategyId: StrategyId.LEGACY_POSITION_REDUCER,
            purpose: "RECOVERY_SELL",
            positionId: "lpr-position",
            cycleId: "lpr-cycle",
          },
        }],
      },
      sellDecision: {
        decision: { outcome: "SUBMIT" },
        orderIntent: {
          quantity: "9",
          price: "12",
          type: "LIMIT_MAKER",
        },
      },
    },
  }
}

function createLprShutdownDependencies({
  accountSnapshotManagerRef = {
    current: {
      refreshAccountSnapshot: async () => ({
        balances: [],
        sourceTime: 123,
      }),
    },
  },
} = {}) {
  return createHarvesterTradingEngineDependencies({
    options: {
      legacyPositionReducerPairs: {
        ADAUSDT: { enabled: true },
        DOGEUSDT: { enabled: false },
      },
      evaluateLegacyPositionReducerTransition: () => ({ ok: true }),
      reconcileOwnedOrders: async () => ({
        ok: true,
        data: { reconciled: 1 },
      }),
      getLegacyPositionReducerSellPlan: async () => createLprShutdownSellPlanResult(),
      getLegacyPositionReducerMarketMetadata: () => ({
        market: {
          id: "market-ada",
          symbol: "ADAUSDT",
        },
      }),
      getPortfolio: () => ({
        getPosition: () => ({ quantity: { amount: "9" } }),
      }),
      accountSnapshotManagerRef,
    },
  })
}

function createLprShutdownState(order) {
  return {
    registry: {
      orders: [order],
      getActiveOrders: () => [order],
      getOwnership: () => ({
        strategyId: StrategyId.LEGACY_POSITION_REDUCER,
        positionId: "lpr-position",
        cycleId: "lpr-cycle",
        purpose: "RECOVERY_SELL",
      }),
    },
  }
}

function createLprShutdownCompositionFixture() {
  const order = createLprShutdownOrder()
  return {
    dependencies: createLprShutdownDependencies(),
    state: createLprShutdownState(order),
  }
}

test("composes LPR shutdown coverage from configured pairs and canonical planner dependencies", async () => {
  const { dependencies, state } = createLprShutdownCompositionFixture()

  assert.deepEqual(
    dependencies.getLegacyPositionReducerShutdownSymbols(),
    ["ADAUSDT"],
    "Only enabled LPR markets should register for shutdown coverage.",
  )
  const result = await dependencies.auditLegacyPositionReducerShutdownSellCoverage({
    state,
    symbols: ["ADAUSDT"],
  })
  assert.equal(result.ok, true, "The shared engine composition must expose the LPR Recovery SELL audit.")
  assert.equal(result.data.covered, true, "The composed LPR Recovery SELL must be proven covered.")
})


test("resolves the account snapshot refresh after the manager is attached to its runtime reference", async () => {
  const accountSnapshotManagerRef = { current: null }
  const dependencies = createLprShutdownDependencies({
    accountSnapshotManagerRef,
  })
  let refreshCalls = 0
  accountSnapshotManagerRef.current = {
    refreshAccountSnapshot: async () => {
      refreshCalls += 1
      return {
        balances: [],
        sourceTime: 123,
      }
    },
  }
  const result = await dependencies.auditLegacyPositionReducerShutdownSellCoverage({
    state: createLprShutdownState(createLprShutdownOrder()),
    symbols: ["ADAUSDT"],
  })
  assert.equal(result.ok, true, "Shutdown coverage must resolve the account snapshot manager after runtime composition.")
  assert.equal(result.data.covered, true, "The delayed manager attachment must still permit canonical Recovery SELL coverage proof.")
  assert.equal(refreshCalls, 1, "The canonical account snapshot must be refreshed exactly once.")
})


test("returns no external-order blocker when a ready account snapshot manager has no reader", () => {
  const dependencies = createHarvesterTradingEngineDependencies({
    options: {
      accountSnapshotManagerRef: {
        current: {
          getReadinessSnapshot: () => ({
            openOrders: { completed: true },
          }),
        },
      },
    },
  })

  assert.equal(
    dependencies.hasUnownedOpenOrdersForSymbol({ symbol: "ADAUSDT" }),
    false,
    "A completed snapshot without an external-order reader must not invent an unowned order.",
  )
})

test("fails closed when LPR shutdown cannot refresh through an unavailable runtime manager", async () => {
  const dependencies = createLprShutdownDependencies({
    accountSnapshotManagerRef: { current: null },
  })

  const result = await dependencies.auditLegacyPositionReducerShutdownSellCoverage({
    state: createLprShutdownState(createLprShutdownOrder()),
    symbols: ["ADAUSDT"],
  })

  assert.equal(result.ok, false)
  assert.equal(
    result.errors[0].code,
    "LEGACY_POSITION_REDUCER_SHUTDOWN_ACCOUNT_REFRESH_FAILED",
    "An unavailable account snapshot manager must prevent a resting Recovery SELL from being declared covered.",
  )
})

test("preserves the startup-owned LPR trace logger and diagnostic flag", () => {
  const traceLogger = {
    debug() {},
    warn() {},
    error() {},
  }
  const dependencies = createHarvesterTradingEngineDependencies({
    options: {
      legacyPositionReducerLogger: traceLogger,
      debugLprSellOrder: true,
      promoteLprSellOrderTraceToWarn: true,
    },
  })

  assert.equal(dependencies.legacyPositionReducerLogger, traceLogger,
    "The engine must retain the startup LPR trace logger instead of replacing it with a generic strategy logger.")
  assert.equal(dependencies.debugLprSellOrder, true,
    "The existing LPR diagnostic flag must reach order-event and submitter dependencies.")
  assert.equal(dependencies.promoteLprSellOrderTraceToWarn, true,
    "The WARN-promotion setting must reach the LPR engine dependencies.")
})
