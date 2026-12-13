import assert from "node:assert/strict"
import nodeTest from "node:test"
import { createAggressiveStopOperations, createShutdownSafetyOperations } from "./create-engine-runtime-operations.js"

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
