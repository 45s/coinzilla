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

nodeTest("skips a cancellation scope that is already marked in progress", async () => {
  const state = {
    registry: {
      getActiveOrders: () => [],
      getOwnership: () => undefined,
    },
    ownedBuyCancellationInProgress: new Set(["ADAUSDT"]),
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

  assert.equal(result.ok, true, "A duplicate cancellation is a safe skipped result.")
  assert.equal(result.data.skipped, true, "An existing in-flight scope must be skipped.")
  assert.equal(result.data.reason, "CANCELLATION_ALREADY_IN_PROGRESS")
  assert.deepEqual([...state.ownedBuyCancellationInProgress], ["ADAUSDT"], "The existing owner's lock must not be released by a duplicate call.")
})
