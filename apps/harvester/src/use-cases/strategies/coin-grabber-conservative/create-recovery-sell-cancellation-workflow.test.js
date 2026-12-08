import assert from "node:assert/strict"
import nodeTest from "node:test"
import { createRecoverySellCancellationWorkflow } from "./create-recovery-sell-cancellation-workflow.js"

function createHarness({ order } = {}) {
  const calls = []
  const state = {
    replacementIntents: new Set(),
  }
  const context = {
    state,
    logger: {
      info: (event) => calls.push({
        type: "log",
        event,
      }),
    },
    publishOrderCancelFailed: (event) => calls.push({
      type: "cancel-failed",
      event,
    }),
    pause: async (event) => calls.push({
      type: "pause",
      event,
    }),
  }
  const workflow = createRecoverySellCancellationWorkflow({
    getOwnedActiveOrders: ({ state: queryState, marketId }) => {
      assert.equal(queryState, state)
      assert.equal(marketId, "ADAUSDT")
      return order ? [order] : []
    },
  })
  return {
    calls,
    state,
    context,
    workflow,
  }
}

nodeTest("recovery SELL cancellation returns zero when no owned active SELL orders exist", async () => {
  const { workflow, context } = createHarness()

  const result = await workflow({
    context,
    symbol: "ADAUSDT",
    marketId: "ADAUSDT",
  })

  assert.equal(result.ok, true)
  assert.equal(result.data.canceled, 0)
})

nodeTest("recovery SELL cancellation defers while the owned order is pending acknowledgement", async () => {
  const order = {
    side: "SELL",
    status: "PENDING",
    clientOrderId: "recovery-sell-pending",
    brokerOrderId: null,
  }
  const { workflow, context, state } = createHarness({ order })

  const result = await workflow({
    context,
    symbol: "ADAUSDT",
    marketId: "ADAUSDT",
  })

  assert.equal(result.ok, true)
  assert.equal(result.data.deferred, true)
  assert.equal(result.data.reason, "RECOVERY_SELL_PENDING_ACKNOWLEDGEMENT")
  assert.equal(state.replacementIntents.has("ADAUSDT"), true)
})

nodeTest("recovery SELL cancellation fails closed and pauses when the owned order state is unknown", async () => {
  const order = {
    side: "SELL",
    status: "UNKNOWN",
    clientOrderId: "recovery-sell-unknown",
    brokerOrderId: null,
  }
  const { workflow, context, calls } = createHarness({ order })

  const result = await workflow({
    context,
    symbol: "ADAUSDT",
    marketId: "ADAUSDT",
  })

  assert.equal(result.ok, false)
  assert.equal(calls.some((call) => call.type === "cancel-failed" &&
    call.event.outcome === "ORDER_STATE_UNKNOWN"), true)
  assert.equal(calls.some((call) => call.type === "pause" &&
    call.event.reason === "RECOVERY_SELL_ORDER_STATE_UNKNOWN"), true)
})
