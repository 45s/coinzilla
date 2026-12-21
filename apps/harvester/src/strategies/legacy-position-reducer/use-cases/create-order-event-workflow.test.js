import assert from "node:assert/strict"
import { test } from "node:test"

import { handleLegacyPositionReducerOrderStatus } from "./create-order-event-workflow.js"

function makeOrder() {
  return {
    clientOrderId: "buy-1",
    brokerOrderId: "broker-buy-1",
    market: {
      id: "ada-market",
      symbol: "ADAUSDT",
    },
    side: "BUY",
    status: "NEW",
    originalQuantity: { amount: "1" },
    executedQuantity: { amount: "0" },
  }
}

test("does not claim ownership of order events from another strategy", async () => {
  const order = makeOrder()
  const result = await handleLegacyPositionReducerOrderStatus({
    dependencies: {
      state: {
        registry: {
          getOwnership: () => ({ strategyId: "CG_conservative" }),
        },
      },
      pause: async () => {
        throw new Error("non-LPR events must not pause this workflow")
      },
    },
    order,
    symbol: "ADAUSDT",
  })

  assert.equal(result, null, "Legacy Position Reducer must not intercept order events owned by another strategy.")
})

test("returns an explicit non-terminal result for an owned Legacy Position Reducer BUY order", async () => {
  const order = makeOrder()
  const result = await handleLegacyPositionReducerOrderStatus({
    dependencies: {
      state: {
        registry: {
          getOwnership: () => ({ strategyId: "legacy-position-reducer" }),
        },
        replacementIntents: new Set(),
        reconciledTerminalOrderClientIds: new Set(),
      },
      pause: async () => {
        throw new Error("a NEW BUY order must not pause the Legacy Position Reducer workflow")
      },
    },
    order,
    symbol: "ADAUSDT",
  })

  assert.equal(result.ok, true, "A non-terminal owned Legacy Position Reducer BUY event must return a successful lifecycle result.")
  assert.equal(result.data.legacyPositionReducerOrder, true, "The event result must explicitly identify Legacy Position Reducer ownership.")
  assert.equal(result.data.waitingForTerminalState, true, "A NEW BUY order must remain in the non-terminal event lifecycle.")
  assert.equal(result.data.terminalFillHistoryReconciled, false, "A non-terminal order must not claim terminal fill-history reconciliation.")
})

test("dispatches historical RS-owned order events through the canonical LPR lifecycle", async () => {
  const order = makeOrder()
  const result = await handleLegacyPositionReducerOrderStatus({
    dependencies: {
      state: {
        registry: {
          getOwnership: () => ({ strategyId: "RS_recoverySeller" }),
        },
        replacementIntents: new Set(),
        reconciledTerminalOrderClientIds: new Set(),
      },
      pause: async () => {
        throw new Error("a historical NEW BUY order must not pause the Legacy Position Reducer workflow")
      },
    },
    order,
    symbol: "ADAUSDT",
  })

  assert.equal(result.ok, true)
  assert.equal(result.data.legacyPositionReducerOrder, true)
  assert.equal(result.data.waitingForTerminalState, true)
  assert.equal(result.data.terminalFillHistoryReconciled, false)
})


test("emits visible LPR order-event ownership diagnostics when tracing is enabled", async () => {
  const previousFlag = process.env.DEBUG_LPR_SELL_ORDER
  const warnings = []
  process.env.DEBUG_LPR_SELL_ORDER = "enabled"
  try {
    const order = makeOrder()
    const result = await handleLegacyPositionReducerOrderStatus({
      dependencies: {
        logger: { warn: (event) => warnings.push(event) },
        debugLprSellOrder: process.env.DEBUG_LPR_SELL_ORDER === "enabled",
        state: {
          registry: {
            getOwnership: () => ({ strategyId: "CG_conservative" }),
          },
        },
        pause: async () => {
          throw new Error("non-LPR events must not pause this workflow")
        },
      },
      order,
      symbol: "ADAUSDT",
    })

    assert.equal(result, null)
    assert.ok(warnings.some((event) => event.message === "LPR_ORDER_TRACE order_event.received"))
    assert.ok(warnings.some((event) => event.message === "LPR_ORDER_TRACE order_event.ownership_resolved"))
    assert.ok(warnings.some((event) => event.message === "LPR_ORDER_TRACE order_event.ignored_non_lpr_order"))
    assert.equal(warnings[0].order.clientOrderId, order.clientOrderId)
  } finally {
    if (previousFlag === undefined) {
      delete process.env.DEBUG_LPR_SELL_ORDER
    } else {
      process.env.DEBUG_LPR_SELL_ORDER = previousFlag
    }
  }
})

test("pauses and returns before later handlers for an unreconciled terminal LPR SELL", async () => {
  const order = {
    ...makeOrder(),
    side: "SELL",
    status: "FILLED",
  }
  let pauseInput
  const result = await handleLegacyPositionReducerOrderStatus({
    dependencies: {
      state: {
        registry: {
          getOwnership: () => ({
            strategyId: "legacy-position-reducer",
            positionId: "position-1",
            cycleId: "cycle-1",
          }),
          getActiveOrders: () => [],
        },
        reconciledTerminalOrderClientIds: new Set(),
      },
      pause: async (input) => {
        pauseInput = input
      },
    },
    order,
    symbol: "ADAUSDT",
  })

  assert.equal(result.ok, false)
  assert.equal(pauseInput.reason, "RS_TERMINAL_SELL_RECONCILIATION_MISSING")
  assert.equal(result.failure.stage, "RS_TERMINAL_SELL_RECONCILIATION")
})


test("defers LPR BUY-fill recovery without canceling the existing Recovery SELL", async () => {
  const order = {
    ...makeOrder(),
    side: "BUY",
    status: "PARTIALLY_FILLED",
    executedQuantity: { amount: "0.5" },
  }
  let cancellationCalls = 0
  const state = {
    registry: {
      getOwnership: () => ({
        strategyId: "legacy-position-reducer",
        positionId: "position-1",
        cycleId: "cycle-1",
      }),
      getActiveOrders: () => [{
        ...makeOrder(),
        clientOrderId: "sell-1",
        brokerOrderId: "broker-sell-1",
        side: "SELL",
        status: "OPEN",
      }],
    },
    replacementIntents: new Set(),
    reconciledTerminalOrderClientIds: new Set(),
    deferredEvaluations: new Set(),
  }

  const result = await handleLegacyPositionReducerOrderStatus({
    dependencies: {
      state,
      pause: async () => {
        throw new Error("A recovery-mode BUY fill must not pause the LPR market.")
      },
      cancelAndReconcileRecoverySells: async () => {
        cancellationCalls += 1
        return { ok: true }
      },
    },
    order,
    symbol: "ADAUSDT",
    recoveryMode: true,
  })

  assert.equal(result.ok, true)
  assert.equal(result.data.recoverySellReplanPending, true)
  assert.equal(cancellationCalls, 0, "Recovery-mode BUY reconciliation must not cancel a resting Recovery SELL.")
  assert.equal(state.deferredEvaluations.has("ADAUSDT"), true)
})

test("does not run deferred LPR SELL repricing for terminal events in recovery mode", async () => {
  const order = {
    ...makeOrder(),
    clientOrderId: "sell-1",
    brokerOrderId: "broker-sell-1",
    side: "SELL",
    status: "FILLED",
  }
  const replacementIntents = new Set(["ADAUSDT"])
  const state = {
    registry: {
      getOwnership: () => ({
        strategyId: "legacy-position-reducer",
        positionId: "position-1",
        cycleId: "cycle-1",
      }),
    },
    replacementIntents,
    reconciledTerminalOrderClientIds: new Set(["sell-1"]),
    deferredEvaluations: new Set(),
  }

  const result = await handleLegacyPositionReducerOrderStatus({
    dependencies: {
      state,
      pause: async () => {
        throw new Error("A reconciled terminal SELL must not pause during recovery-mode event application.")
      },
    },
    order,
    symbol: "ADAUSDT",
    recoveryMode: true,
  })

  assert.equal(result.ok, true)
  assert.equal(result.data.terminalFillHistoryReconciled, true)
  assert.equal(replacementIntents.has("ADAUSDT"), true, "Recovery-mode reconciliation must not consume the ordinary SELL replacement intent.")
})
