import assert from "node:assert/strict"
import nodeTest from "node:test"
import { StrategyId } from "../../../../shared/domain/strategy-ids.js"
import { createAggressiveStopOperations, createConservativeEngineRuntimeOperations, createShutdownSafetyOperations } from "./create-engine-runtime-operations.js"

nodeTest("invalidates shutdown safety before reconciling owned orders", async () => {
  const calls = []
  const context = {
    invalidateShutdownSafety: (input) => calls.push(["invalidate", input]),
    reconcileOwnedOrders: async (input) => {
      calls.push(["reconcile", input])
      return { ok: true }
    },
    cancelOwnedBuyOrdersForShutdown: async () => ({ ok: true }),
    reconcileRecoverySellsForShutdown: async () => ({ ok: true }),
    runTransition: async ({ task }) => task(),
    state: {
      shutdownBuyGate: false,
      deferredEvaluations: new Set(),
    },
  }
  createShutdownSafetyOperations({ context })
  const result = await context.reconcileOwnedOrders({
    symbol: "ADAUSDT",
  })
  assert.equal(result.ok, true, "Owned-order reconciliation must continue after invalidating the old proof.")
  assert.deepEqual(calls, [
    ["invalidate", {
      symbol: "ADAUSDT",
      reason: "OWNED_ORDER_RECONCILIATION",
    }],
    ["reconcile", {
      symbol: "ADAUSDT",
    }],
  ], "A prior shutdown safety proof must be invalidated before reconciliation changes canonical state.")
})

nodeTest("does not invalidate Conservative safety for LPR-owned recovery-mode reconciliation", async () => {
  const calls = []
  const context = {
    invalidateShutdownSafety: (input) => calls.push(["invalidate", input]),
    reconcileOwnedOrders: async (input) => {
      calls.push(["reconcile", input])
      return { ok: true }
    },
    cancelOwnedBuyOrdersForShutdown: async () => ({ ok: true }),
    reconcileRecoverySellsForShutdown: async () => ({ ok: true }),
    runTransition: async ({ task }) => task(),
    state: {
      shutdownBuyGate: true,
      deferredEvaluations: new Set(),
    },
  }
  createShutdownSafetyOperations({ context })

  const options = {
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    symbol: "ADAUSDT",
    activeOnly: true,
    recoveryMode: true,
  }
  const result = await context.reconcileOwnedOrders(options)

  assert.equal(result.ok, true, "LPR-owned recovery reconciliation must complete.")
  assert.deepEqual(
    calls,
    [["reconcile", options]],
    "LPR reconciliation must not invalidate the independent Conservative market proof.",
  )
})

nodeTest("exposes LPR shutdown sell coverage through the shared engine runtime", async () => {
  const auditCalls = []
  const state = {
    shutdownBuyGate: true,
    deferredEvaluations: new Set(),
  }
  const runTransition = async ({ task }) => task()
  const context = {
    invalidateShutdownSafety: () => undefined,
    reconcileOwnedOrders: async () => ({ ok: true }),
    cancelOwnedBuyOrdersForShutdown: async () => ({
      ok: true,
    }),
    reconcileRecoverySellsForShutdown: async () => ({
      ok: true,
    }),
    runTransition,
    state,
    dependencies: {
      getLegacyPositionReducerShutdownSymbols: () => ["ADAUSDT"],
      auditLegacyPositionReducerShutdownSellCoverage: async (options) => {
        auditCalls.push(options)
        return {
          ok: true,
          data: {
            covered: true,
            symbols: [{
              symbol: "ADAUSDT",
              covered: true,
            }],
          },
        }
      },
    },
  }

  createShutdownSafetyOperations({ context })

  assert.deepEqual(context.getLegacyPositionReducerShutdownSymbols(), ["ADAUSDT"])
  const result = await context.auditLegacyPositionReducerShutdownSellCoverage({
    symbols: ["ADAUSDT"],
  })

  assert.equal(result.ok, true)
  assert.equal(auditCalls.length, 1)
  assert.equal(auditCalls[0].state, state, "The LPR audit must use the live account-wide runtime state.")
  assert.equal(auditCalls[0].runTransition, runTransition, "The LPR audit must serialize through the shared transition queue.")
  assert.equal(auditCalls[0].reconcileOwnedOrders, context.reconcileOwnedOrders, "The LPR audit must reconcile its own active orders before proving coverage.")
})

nodeTest("keeps deferred strategy evaluations closed after the shutdown BUY gate is latched", async () => {
  const calls = []
  const context = {
    invalidateShutdownSafety: () => undefined,
    reconcileOwnedOrders: async () => ({ ok: true }),
    cancelOwnedBuyOrdersForShutdown: async () => ({ ok: true }),
    reconcileRecoverySellsForShutdown: async () => ({ ok: true }),
    runTransition: async ({ task }) => task(),
    evaluateLatestTransition: async (input) => {
      calls.push(input)
      return { ok: true }
    },
    state: {
      shutdownBuyGate: true,
      deferredEvaluations: new Set(["ADAUSDT", "DOGEUSDT"]),
    },
  }
  createShutdownSafetyOperations({ context })
  const result = await context.resumeDeferredEvaluations()
  assert.equal(result.ok, true, "The shutdown gate should return an explicit skipped result.")
  assert.equal(result.data.skipped, true, "Deferred BUY evaluations must remain closed during shutdown.")
  assert.equal(result.data.reason, "CONSERVATIVE_SHUTDOWN_BUY_GATE_ACTIVE")
  assert.deepEqual(calls, [], "No deferred strategy evaluation may run after the shutdown BUY gate is latched.")
})


nodeTest("uses the injected Aggressive public capability to compose GC stop operations", () => {
  const workflow = {
    stopAggressiveMarket: () => "stopped",
    resumeAggressiveMarket: () => "resumed",
    isAggressiveMarketStopped: () => false,
  }
  let receivedOptions
  const context = {
    dependencies: {
      aggressivePairs: { DOGEUSDT: {} },
      createAggressiveStopWorkflow: (options) => {
        receivedOptions = options
        return workflow
      },
      getAggressiveGridState: () => undefined,
      getAggressiveInventoryBasisLedger: () => undefined,
    },
    aggressiveStoppedMarkets: new Set(),
    getCurrentMarketMetadata: () => undefined,
    state: {
      registry: {
        orders: [],
        getOwnership: () => undefined,
      },
    },
    runTransition: async () => undefined,
    cancelOwnedBuyOrdersForShutdown: async () => undefined,
    reconcileOwnedOrders: async () => undefined,
    evaluateLatest: async () => undefined,
  }

  createAggressiveStopOperations({ context })

  assert.equal(context.stopAggressiveMarket, workflow.stopAggressiveMarket)
  assert.equal(context.resumeAggressiveMarket, workflow.resumeAggressiveMarket)
  assert.equal(context.isAggressiveMarketStopped, workflow.isAggressiveMarketStopped)
  assert.equal(receivedOptions.aggressivePairs, context.dependencies.aggressivePairs)
})

nodeTest("fails closed when Aggressive markets are configured without the injected stop capability", () => {
  assert.throws(
    () => createAggressiveStopOperations({
      context: {
        dependencies: { aggressivePairs: { DOGEUSDT: {} } },
      },
    }),
    /shared bootstrap to inject the Aggressive stop capability/,
  )
})



function createShutdownSafetyOperationsHarness() {
  const calls = []
  const context = {
    invalidateShutdownSafety: (input) => calls.push(["invalidate", input]),
    reconcileOwnedOrders: async () => ({ ok: true }),
    cancelOwnedBuyOrdersForShutdown: async (input) => {
      calls.push(["cancel", input])
      return { ok: true }
    },
    reconcileRecoverySellsForShutdown: async (input) => {
      calls.push(["recovery-sell", input])
      return { ok: true }
    },
    runTransition: async ({ task }) => task(),
    state: {
      shutdownBuyGate: false,
      deferredEvaluations: new Set(["ADAUSDT", "DOGEUSDT"]),
    },
    evaluateLatestTransition: async ({ symbol }) => ({
      ok: true,
      data: {
        symbol,
      },
    }),
  }
  createShutdownSafetyOperations({ context })
  return {
    calls,
    context,
  }
}

nodeTest("invalidates shutdown safety for BUY cancellation and recovery SELL reconciliation", async () => {
  const { calls, context } = createShutdownSafetyOperationsHarness()
  await context.cancelOwnedBuyOrdersForShutdown({
    symbol: "ADAUSDT",
  })
  await context.reconcileRecoverySellsForShutdown({
    symbols: ["DOGEUSDT"],
  })
  const resumed = await context.resumeDeferredEvaluations()
  assert.equal(resumed.ok, true, "Deferred evaluations must resume while the shutdown BUY gate is open.")
  assert.equal(resumed.data.results.length, 2, "Every deferred market must be evaluated.")
  assert.deepEqual(
    calls,
    [
      [
        "invalidate",
        {
          symbol: "ADAUSDT",
          reason: "OWNED_BUY_CANCELLATION",
        },
      ],
      [
        "cancel",
        {
          symbol: "ADAUSDT",
        },
      ],
      [
        "invalidate",
        {
          symbols: ["DOGEUSDT"],
          reason: "RECOVERY_SELL_RECONCILIATION",
        },
      ],
      [
        "recovery-sell",
        {
          symbols: ["DOGEUSDT"],
        },
      ],
    ],
    "Each shutdown mutation must invalidate its matching safety proof before it runs.",
  )
})

nodeTest("does not require an Aggressive stop workflow when no Aggressive markets are configured", () => {
  const context = {
    dependencies: {
      aggressivePairs: {},
    },
  }
  assert.doesNotThrow(
    () => createAggressiveStopOperations({ context }),
    "An account with no Aggressive markets must not require an unused stop capability.",
  )
})


nodeTest("covers optional shutdown mutation scopes and the latched BUY gate", async () => {
  const invalidations = []
  const context = {
    invalidateShutdownSafety: (input) => invalidations.push(input),
    reconcileOwnedOrders: async (input) => input,
    cancelOwnedBuyOrdersForShutdown: async (input) => input,
    reconcileRecoverySellsForShutdown: async (input) => input,
    state: {
      shutdownBuyGate: false,
      deferredEvaluations: new Set(),
    },
    runTransition: async ({ task }) => task(),
    evaluateLatestTransition: async () => ({ ok: true }),
  }
  createShutdownSafetyOperations({ context })
  await context.reconcileOwnedOrders({
    symbol: "ADAUSDT",
    symbols: ["ADAUSDT", "DOGEUSDT"],
  })
  await context.reconcileOwnedOrders({})
  await context.cancelOwnedBuyOrdersForShutdown({})
  await context.reconcileRecoverySellsForShutdown({})
  assert.deepEqual(
    invalidations.map(({ reason }) => reason),
    [
      "OWNED_ORDER_RECONCILIATION",
      "OWNED_ORDER_RECONCILIATION",
      "OWNED_BUY_CANCELLATION",
      "RECOVERY_SELL_RECONCILIATION",
    ],
    "Each mutation invalidates its proof even when optional market scopes are omitted.",
  )
  context.state.shutdownBuyGate = true
  const resumed = await context.resumeDeferredEvaluations()
  assert.equal(resumed.data.skipped, true, "A latched shutdown BUY gate must keep deferred evaluations closed.")
  assert.equal(resumed.data.reason, "CONSERVATIVE_SHUTDOWN_BUY_GATE_ACTIVE")
})

nodeTest("composes the full Conservative runtime operations and exposes its public market APIs", () => {
  const context = {
    state: {
      shutdownBuyGate: false,
      deferredEvaluations: new Set(),
    },
    dependencies: {
      aggressivePairs: {},
    },
    reconcileOwnedOrders: async () => ({ ok: true }),
    cancelOwnedBuyOrdersForShutdown: async () => ({ ok: true }),
    reconcileRecoverySellsForShutdown: async () => ({ ok: true }),
    invalidateShutdownSafety: () => {},
    runTransition: async ({ task }) => task(),
    evaluateLatestTransition: async () => ({ ok: true }),
    getCurrentMarketMetadata: () => undefined,
    pairs: {},
    hasBlockingOpenOrdersForSymbol: () => false,
    isVolatilityProtectionEnabledForSymbol: () => false,
  }
  createConservativeEngineRuntimeOperations({ context })
  assert.equal(typeof context.processMarketPrice, "function")
  assert.equal(typeof context.processBookTicker, "function")
  assert.equal(typeof context.processUserDataEvent, "function")
  assert.equal(typeof context.evaluateLatest, "function")
  assert.equal(typeof context.getOperatorMarketSnapshots, "function")
})


nodeTest("invalidates owner-wide BUY cancellation and order reconciliation with normalized symbol scopes", async () => {
  const invalidations = []
  const context = {
    invalidateShutdownSafety: (input) => invalidations.push(input),
    state: {
      shutdownBuyGate: false,
      deferredEvaluations: new Set(),
      registry: {
        orders: [],
        getOwnership: () => undefined,
      },
    },
    dependencies: {
      isStopping: () => true,
    },
    pairs: {},
    getCurrentMarketMetadata: () => undefined,
    cancelOwnedBuyOrdersForShutdown: async () => ({ ok: true }),
    reconcileOwnedOrders: async () => ({ ok: true }),
    runTransition: async ({ task }) => task(),
  }

  createShutdownSafetyOperations({ context })

  await context.cancelOwnedBuysForShutdown({ symbol: "DOGEUSDT" })
  await context.reconcileOwnedOrdersForShutdown({ symbol: "ADAUSDT" })
  await context.cancelOwnedBuysForShutdown({})
  await context.reconcileOwnedOrdersForShutdown({})

  assert.deepEqual(invalidations, [
    {
      symbols: ["DOGEUSDT"],
      reason: "ALL_OWNED_BUY_CANCELLATION",
    },
    {
      symbols: ["ADAUSDT"],
      reason: "ALL_OWNED_ORDER_RECONCILIATION",
    },
    {
      reason: "ALL_OWNED_BUY_CANCELLATION",
    },
    {
      reason: "ALL_OWNED_ORDER_RECONCILIATION",
    },
  ])
})

nodeTest("composes an injected Aggressive stop workflow with strategy-owned state capabilities", () => {
  const calls = []
  const context = {
    dependencies: {
      aggressivePairs: {
        ADAUSDT: {},
      },
      createAggressiveStopWorkflow: (options) => {
        calls.push(options)
        return {
          stopAggressiveMarket: () => ({ ok: true }),
          resumeAggressiveMarket: () => ({ ok: true }),
          isAggressiveMarketStopped: () => false,
        }
      },
    },
    aggressiveStoppedMarkets: new Set(),
    state: {
      registry: {
        orders: [],
        getOwnership: () => undefined,
      },
    },
    getCurrentMarketMetadata: () => undefined,
    runTransition: async () => ({ ok: true }),
    cancelOwnedBuyOrdersForShutdown: async () => ({ ok: true }),
    reconcileOwnedOrders: async () => ({ ok: true }),
    evaluateLatest: async () => ({ ok: true }),
  }
  createAggressiveStopOperations({ context })
  assert.equal(typeof context.stopAggressiveMarket, "function")
  assert.equal(typeof context.resumeAggressiveMarket, "function")
  assert.equal(context.isAggressiveMarketStopped(), false)
  assert.equal(calls.length, 1, "The bootstrap must compose the injected strategy-owned stop workflow once.")
})


nodeTest("fails closed when configured Aggressive markets have no injected stop capability", () => {
  const context = {
    dependencies: {
      aggressivePairs: {
        ADAUSDT: {},
      },
    },
  }

  assert.throws(
    () => createAggressiveStopOperations({ context }),
    /Configured Aggressive markets require the shared bootstrap to inject the Aggressive stop capability/,
    "Configured Aggressive markets must never silently omit their stop capability.",
  )
})


nodeTest("defaults Aggressive market configuration to an empty map when the shared bootstrap omits it", () => {
  let receivedOptions
  const workflow = {
    stopAggressiveMarket: () => ({ ok: true }),
    resumeAggressiveMarket: () => ({ ok: true }),
    isAggressiveMarketStopped: () => false,
  }
  const context = {
    dependencies: {
      createAggressiveStopWorkflow: (options) => {
        receivedOptions = options
        return workflow
      },
    },
    aggressiveStoppedMarkets: new Set(),
    state: {
      registry: {
        orders: [],
        getOwnership: () => undefined,
      },
    },
    runTransition: async ({ task }) => task(),
    cancelOwnedBuyOrdersForShutdown: async () => ({ ok: true }),
    reconcileOwnedOrders: async () => ({ ok: true }),
    evaluateLatest: async () => ({ ok: true }),
  }

  createAggressiveStopOperations({ context })

  assert.deepEqual(
    receivedOptions.aggressivePairs,
    {},
    "An omitted Aggressive market configuration must be normalized to an empty map.",
  )
  assert.equal(context.stopAggressiveMarket, workflow.stopAggressiveMarket)
})


nodeTest("proves LPR shutdown coverage immediately when no LPR markets are configured", () => {
  const context = {
    dependencies: {
      getLegacyPositionReducerShutdownSymbols: () => [],
    },
  }

  createShutdownSafetyOperations({ context })
  const result = context.auditLegacyPositionReducerShutdownSellCoverage()

  assert.equal(result.ok, true)
  assert.equal(result.data.covered, true)
  assert.deepEqual(result.data.symbols, [])
})

nodeTest("fails closed when LPR markets are configured without the shutdown coverage audit", () => {
  const context = {
    dependencies: {
      getLegacyPositionReducerShutdownSymbols: () => ["ADAUSDT"],
    },
  }

  createShutdownSafetyOperations({ context })
  const result = context.auditLegacyPositionReducerShutdownSellCoverage()

  assert.equal(result.ok, false)
  assert.equal(result.errors[0].code, "RECOVERY_SELL_COVERAGE_UNVERIFIED")
})
