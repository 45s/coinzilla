import assert from "node:assert/strict"
import test from "node:test"
import {
  createHarvesterTradingEngine,
  createHarvesterTradingEngineDependencies,
  validateLegacyPositionReducerCancellationScope,
} from "./create-harvester-trading-engine.js"
import { StrategyId } from "../domain/strategy-ids.js"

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
    true,
    "Missing external-order ownership evidence must fail closed for BLOCK policies.",
  )
  assert.equal(
    dependencies.isMarketBookFresh({ symbol: "ADAUSDT" }),
    false,
    "Missing market-book freshness must remain fail-closed.",
  )
})

test("resolves the LPR order trace flag only from the bootstrap environment", () => {
  const enabled = createHarvesterTradingEngineDependencies({
    options: {},
    env: {
      DEBUG_LPR_SELL_ORDER: "enabled",
    },
  })
  assert.equal(enabled.debugLprSellOrder, true,
    "The exact documented value must enable LPR order diagnostics.")

  for (const value of [undefined, "", "true", "1", "ENABLED", "disabled"]) {
    const disabled = createHarvesterTradingEngineDependencies({
      options: {},
      env: {
        DEBUG_LPR_SELL_ORDER: value,
      },
    })
    assert.equal(disabled.debugLprSellOrder, false,
      `Unexpected environment value ${String(value)} must leave diagnostics disabled.`)
  }
})


test("prefers an explicit unowned-order reader over the account snapshot manager", () => {
  const observedSymbols = []
  const dependencies = createHarvesterTradingEngineDependencies({
    options: {
      hasUnownedOpenOrdersForSymbol: ({ symbol }) => {
        observedSymbols.push(symbol)
        return symbol === "ADAUSDT"
      },
      accountSnapshotManagerRef: {
        current: {
          getReadinessSnapshot: () => ({ openOrders: { completed: true } }),
          hasUnownedOpenOrdersForSymbol: () => {
            throw new Error("The supplied reader must take precedence.")
          },
        },
      },
    },
  })
  assert.equal(
    dependencies.hasUnownedOpenOrdersForSymbol({ symbol: "ADAUSDT" }),
    true,
    "The explicit ownership reader must report the unowned ADAUSDT order.",
  )
  assert.equal(
    dependencies.hasUnownedOpenOrdersForSymbol({ symbol: "DOGEUSDT" }),
    false,
    "The explicit ownership reader must preserve symbol-scoped ownership results.",
  )
  assert.deepEqual(
    observedSymbols,
    ["ADAUSDT", "DOGEUSDT"],
    "Both symbol queries must be delegated to the explicitly supplied reader.",
  )
})

test("fails closed when a completed open-orders snapshot has no ownership reader", () => {
  const dependencies = createHarvesterTradingEngineDependencies({
    options: {
      accountSnapshotManagerRef: {
        current: {
          getReadinessSnapshot: () => ({ openOrders: { completed: true } }),
        },
      },
    },
  })
  assert.equal(
    dependencies.hasUnownedOpenOrdersForSymbol({ symbol: "ADAUSDT" }),
    true,
    "A completed snapshot without an ownership reader must fail closed instead of implying no external order.",
  )
})

test("uses the account snapshot manager's unowned-order reader when no override is supplied", () => {
  const observedSymbols = []
  const accountSnapshotManager = {
    getReadinessSnapshot: () => ({
      openOrders: {
        completed: true,
        readiness: "BLOCKED",
        unownedSymbols: ["ADAUSDT"],
      },
    }),
    hasUnownedOpenOrdersForSymbol: ({ symbol }) => {
      observedSymbols.push(symbol)
      return symbol === "ADAUSDT"
    },
  }
  const dependencies = createHarvesterTradingEngineDependencies({
    options: {
      accountSnapshotManagerRef: {
        current: accountSnapshotManager,
      },
    },
  })

  assert.equal(dependencies.hasUnownedOpenOrdersForSymbol({ symbol: "ADAUSDT" }), true)
  assert.equal(dependencies.hasUnownedOpenOrdersForSymbol({ symbol: "DOGEUSDT" }), false)
  assert.deepEqual(observedSymbols, ["ADAUSDT", "DOGEUSDT"])
})


test("fails closed while the account-wide open-orders snapshot is incomplete", () => {
  const dependencies = createHarvesterTradingEngineDependencies({
    options: {
      accountSnapshotManagerRef: {
        current: {
          getReadinessSnapshot: () => ({
            openOrders: {
              completed: false,
              readiness: "UNKNOWN",
            },
          }),
          hasUnownedOpenOrdersForSymbol: () => false,
        },
      },
    },
  })

  assert.equal(dependencies.hasUnownedOpenOrdersForSymbol({ symbol: "ADAUSDT" }), true)
})

test("fails closed when a completed open-orders snapshot has no symbol ownership reader", () => {
  const dependencies = createHarvesterTradingEngineDependencies({
    options: {
      accountSnapshotManagerRef: {
        current: {
          getReadinessSnapshot: () => ({
            openOrders: {
              completed: true,
              readiness: "READY",
            },
          }),
        },
      },
    },
  })

  assert.equal(
    dependencies.hasUnownedOpenOrdersForSymbol({ symbol: "ADAUSDT" }),
    true,
    "A completed snapshot without its symbol ownership reader is not proof that no unowned order exists.",
  )
})

test("scopes a completed account-wide BLOCKED audit to the symbol with an unowned order", () => {
  const dependencies = createHarvesterTradingEngineDependencies({
    options: {
      accountSnapshotManagerRef: {
        current: {
          getReadinessSnapshot: () => ({
            openOrders: {
              completed: true,
              readiness: "BLOCKED",
              unownedSymbols: ["LINKUSDT"],
            },
          }),
          hasUnownedOpenOrdersForSymbol: ({ symbol }) => symbol === "LINKUSDT",
        },
      },
    },
  })

  assert.equal(dependencies.hasUnownedOpenOrdersForSymbol({ symbol: "ADAUSDT" }), false)
  assert.equal(dependencies.hasUnownedOpenOrdersForSymbol({ symbol: "LINKUSDT" }), true)
})
