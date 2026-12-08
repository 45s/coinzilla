import assert from "node:assert/strict"
import nodeTest from "node:test"
import { createOwnedOrderManagementHandlers } from "./create-conservative-owned-order-management.js"

nodeTest("returns a no-op cancellation result when the market has no active Conservative BUY orders", async () => {
  const state = {
    registry: {
      getActiveOrders: () => [],
      getOwnership: () => undefined,
    },
    ownedBuyCancellationInProgress: new Set(),
    journalFillsById: new Map(),
  }
  const handlers = createOwnedOrderManagementHandlers({
    state,
    broker: {},
    processExecutionFillTransition: async () => ({ ok: true }),
    processUserDataEventTransition: async () => ({ ok: true }),
    pause: async () => ({ ok: true }),
    ensureCancellationEligible: async () => ({ ok: true }),
    publishDurableIntent: async () => ({ ok: true }),
    cancelOrderWithOperationalState: async () => ({ ok: true }),
    markCancellationUnknown: async () => ({ ok: true }),
    markCancellationFailure: async () => ({ ok: true }),
    publishOrderCancelled: () => undefined,
    publishOrderCancelFailed: () => undefined,
    runTransition: ({ task }) => task(),
  })
  const result = await handlers.cancelOwnedBuyOrders({
    symbol: "ADAUSDT",
    reason: "OPERATOR_BUY_PAUSE",
  })
  assert.equal(result.ok, true, "A market with no owned BUY orders must be a successful no-op.")
  assert.deepEqual(result.data, {
    canceled: 0,
    reconciled: 0,
  }, "The no-op result must report zero cancellations and zero reconciliations.")
  assert.equal(state.ownedBuyCancellationInProgress.size, 0, "The cancellation scope lock must always be released.")
})

nodeTest("rejects a duplicate in-flight market cancellation without starting a second cancellation", async () => {
  const state = {
    registry: {
      getActiveOrders: () => [],
      getOwnership: () => undefined,
    },
    ownedBuyCancellationInProgress: new Set(),
    journalFillsById: new Map(),
  }
  let releaseFirst
  const firstGate = new Promise((resolve) => {
    releaseFirst = resolve
  })
  let transitionCalls = 0
  const handlers = createOwnedOrderManagementHandlers({
    state,
    broker: {},
    processExecutionFillTransition: async () => ({ ok: true }),
    processUserDataEventTransition: async () => ({ ok: true }),
    pause: async () => ({ ok: true }),
    ensureCancellationEligible: async () => ({ ok: true }),
    publishDurableIntent: async () => ({ ok: true }),
    cancelOrderWithOperationalState: async () => ({ ok: true }),
    markCancellationUnknown: async () => ({ ok: true }),
    markCancellationFailure: async () => ({ ok: true }),
    publishOrderCancelled: () => undefined,
    publishOrderCancelFailed: () => undefined,
    runTransition: async ({ task }) => {
      transitionCalls += 1
      if (transitionCalls === 1) {
        await firstGate
      }
      return task()
    },
  })
  const first = handlers.cancelOwnedBuyOrders({
    symbol: "ADAUSDT",
    reason: "OPERATOR_BUY_PAUSE",
  })
  await Promise.resolve()
  const second = await handlers.cancelOwnedBuyOrders({
    symbol: "ADAUSDT",
    reason: "OPERATOR_BUY_PAUSE",
  })
  assert.equal(second.data.skipped, true, "A duplicate in-flight cancellation must be skipped.")
  assert.equal(second.data.reason, "CANCELLATION_ALREADY_IN_PROGRESS")
  releaseFirst()
  const firstResult = await first
  assert.equal(firstResult.ok, true, "The original cancellation attempt must still complete.")
  assert.equal(state.ownedBuyCancellationInProgress.size, 0, "The in-flight scope must be released after completion.")
})
