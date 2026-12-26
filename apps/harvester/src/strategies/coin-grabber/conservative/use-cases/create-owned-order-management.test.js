import assert from "node:assert/strict"
import nodeTest from "node:test"
import { createOwnedOrderManagementHandlers } from "./create-owned-order-management.js"

nodeTest("returns a no-op cancellation result when the market has no active Conservative BUY orders", async () => {
  const state = {
    registry: {
      orders: [],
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

nodeTest("exposes targeted owned-order fill reconciliation and fails closed without broker history", async () => {
  const order = {
    clientOrderId: "rs-sell-1",
    brokerOrderId: "broker-sell-1",
    market: {
      id: "ada-market",
      symbol: "ADAUSDT",
    },
    side: "SELL",
    status: "OPEN",
    originalQuantity: { amount: "1" },
    executedQuantity: { amount: "0" },
  }
  const calls = []
  const state = {
    registry: {
      orders: [order],
      getOrder: () => order,
      getOwnership: () => undefined,
      getActiveOrders: () => [],
    },
    journalFillsById: new Map(),
    processedFillIdsByOrder: new Map(),
    ownedBuyCancellationInProgress: new Set(),
  }
  const handlers = createOwnedOrderManagementHandlers({
    state,
    broker: {},
    processExecutionFillTransition: async () => ({ ok: true }),
    processUserDataEventTransition: async () => ({ ok: true }),
    pause: async (event) => calls.push(event),
    ensureCancellationEligible: async () => ({ ok: true }),
    publishDurableIntent: async () => ({ ok: true }),
    cancelOrderWithOperationalState: async () => ({ ok: true }),
    markCancellationUnknown: async () => ({ ok: true }),
    markCancellationFailure: async () => ({ ok: true }),
    publishOrderCancelled: () => undefined,
    publishOrderCancelFailed: () => undefined,
    runTransition: ({ task }) => task(),
  })

  assert.equal(typeof handlers.reconcileOwnedOrderFills, "function", "Owned-order management must expose the targeted active-order fill reconciliation boundary.")
  const result = await handlers.reconcileOwnedOrderFills({ order })

  assert.equal(result.ok, false, "Missing broker history capability must fail closed instead of accepting active SELL coverage.")
  assert.equal(calls.some((call) =>
    call.reason === "REST_ACTIVE_ORDER_FILL_RECONCILIATION_FAILED"), true, "The market must be paused when canonical active-order history cannot be collected.")
})

