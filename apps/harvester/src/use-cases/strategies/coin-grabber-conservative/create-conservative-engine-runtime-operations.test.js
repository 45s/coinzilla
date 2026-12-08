import assert from "node:assert/strict"
import nodeTest from "node:test"
import { createShutdownSafetyOperations } from "./create-conservative-engine-runtime-operations.js"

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
