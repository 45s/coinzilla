import assert from "node:assert/strict"
import test from "node:test"
import { createOrderMerger } from "./create-order-merger.js"

const marketRules = {
  tickSize: "0.01",
  stepSize: "0.1",
  minQuantity: "0.1",
  minNotional: "1",
}

function source({ id, price } = {}) {
  return {
    brokerOrderId: id,
    providerInstanceId: "provider-a",
    accountId: "account-a",
    environment: "testnet",
    symbol: "ADAUSDT",
    side: "SELL",
    type: "LIMIT",
    timeInForce: "GTC",
    status: "OPEN",
    originalQuantity: "10",
    executedQuantity: "0",
    remainingQuantity: "10",
    limitPrice: price,
  }
}

function fixture({ cancel, submit } = {}) {
  const orders = [
    source({
      id: "1",
      price: "1",
    }),
    source({
      id: "2",
      price: "2",
    }),
    source({
      id: "3",
      price: "3",
    }),
  ]
  const calls = []
  const port = {
    isMutationReady: true,
    async readOrders({ sourceOrderIds }) {
      calls.push(["read", sourceOrderIds])
      return {
        ok: true,
        data: orders.filter(order => sourceOrderIds.includes(order.brokerOrderId)),
      }
    },
    async cancelOrder(input) {
      calls.push(["cancel", input.brokerOrderId])
      const result = cancel
        ? await cancel({
            input,
            orders,
          })
        : {
            ok: true,
            mutationOutcome: "CONFIRMED",
          }
      if (result?.ok === true || result?.mutationOutcome === "CONFIRMED") {
        const order = orders.find(item => item.brokerOrderId === input.brokerOrderId)
        if (order) {
          order.status = "CANCELED"
        }
      }
      return result
    },
    async submitOrder(input) {
      calls.push(["submit", input])
      return submit ? submit(input) : {
        ok: true,
        data: { brokerOrderId: "replacement" },
      }
    },
  }
  return {
    orders,
    calls,
    port,
  }
}

function merge({ state, ...overrides } = {}) {
  const merger = createOrderMerger({ port: state.port })
  return merger({
    orders: state.orders.map(order => ({ ...order })),
    marketRules,
    confirmation: "MERGE SELECTED ORDERS",
    ...overrides,
  })
}

test("cancels and verifies every source order before submitting one exact replacement", async () => {
  const state = fixture()
  const result = await merge({ state })

  assert.equal(result.ok, true)
  assert.equal(result.data.replacement.quantity, "30")
  assert.equal(result.data.replacement.price, "2")
  assert.deepEqual(result.data.cancelledOrderIds, ["1", "2", "3"])
  assert.equal(state.calls.filter(call => call[0] === "cancel").length, 3)
  assert.equal(state.calls.filter(call => call[0] === "submit").length, 1)
  assert.ok(state.calls.findIndex(call => call[0] === "submit") >
    state.calls.map(call => call[0] === "read" ? 1 : -1).lastIndexOf(1))
})

test("requires explicit confirmation and performs no broker operations", async () => {
  const state = fixture()
  const result = await merge({
    state,
    confirmation: undefined,
  })

  assert.equal(result.error.code, "TRADING_CONSOLE_MERGE_CONFIRMATION_REQUIRED")
  assert.deepEqual(state.calls, [])
})

test("stops before replacement when a cancellation outcome is unknown", async () => {
  const state = fixture({
    cancel: async () => ({
      ok: false,
      mutationOutcome: "OUTCOME_UNKNOWN",
    }),
  })
  const result = await merge(state)

  assert.equal(result.error.code, "TRADING_CONSOLE_MERGE_CANCELLATION_OUTCOME_UNKNOWN")
  assert.equal(state.calls.some(call => call[0] === "submit"), false)
})

test("stops before replacement when an order remains open after cancellation", async () => {
  const state = fixture({
    cancel: async () => ({
      ok: true,
      mutationOutcome: "CONFIRMED",
    }),
  })
  state.port.cancelOrder = async input => {
    state.calls.push(["cancel", input.brokerOrderId])
    return {
      ok: true,
      mutationOutcome: "CONFIRMED",
    }
  }
  const result = await merge(state)

  assert.equal(result.error.code, "TRADING_CONSOLE_MERGE_CANCELLATION_UNVERIFIED")
  assert.equal(state.calls.some(call => call[0] === "submit"), false)
})

test("reports replacement submission uncertainty without retrying", async () => {
  const state = fixture({
    submit: async () => {
      throw new Error("connection lost")
    },
  })
  const result = await merge(state)

  assert.equal(result.mutationOutcome, "UNKNOWN")
  assert.equal(result.error.code, "TRADING_CONSOLE_MERGE_REPLACEMENT_OUTCOME_UNKNOWN")
  assert.equal(state.calls.filter(call => call[0] === "submit").length, 1)
})

test("requires an observed canceled order instead of treating a missing order as proof", async () => {
  const state = fixture()
  let reads = 0
  state.port.readOrders = async ({ sourceOrderIds }) => {
    reads += 1
    if (reads === 1) {
      return {
        ok: true,
        data: state.orders.filter(order => sourceOrderIds.includes(order.brokerOrderId)),
      }
    }
    return {
      ok: true,
      data: [],
    }
  }
  const result = await merge(state)

  assert.equal(result.error.code, "TRADING_CONSOLE_MERGE_CANCELLATION_UNVERIFIED")
  assert.equal(state.calls.some(call => call[0] === "submit"), false)
})

test("stops when a source order partially fills during cancellation", async () => {
  const state = fixture({
    cancel: async ({ input, orders }) => {
      const order = orders.find(item => item.brokerOrderId === input.brokerOrderId)
      order.executedQuantity = "1"
      order.remainingQuantity = "9"
      return {
        ok: true,
        mutationOutcome: "CONFIRMED",
      }
    },
  })
  const result = await merge(state)

  assert.equal(result.error.code, "TRADING_CONSOLE_MERGE_SOURCE_FILLED_DURING_CANCEL")
  assert.equal(state.calls.some(call => call[0] === "submit"), false)
})

test("stops immediately on a definite cancellation rejection", async () => {
  const state = fixture({
    cancel: async () => ({
      ok: false,
      mutationOutcome: "NOT_SENT",
    }),
  })
  const result = await merge({ state })

  assert.equal(result.error.code, "TRADING_CONSOLE_MERGE_CANCELLATION_REJECTED")
  assert.equal(state.calls.filter(call => call[0] === "read").length, 1)
  assert.equal(state.calls.some(call => call[0] === "submit"), false)
})

test("stops when immutable order type changes in the cancellation readback", async () => {
  const state = fixture({
    cancel: async ({ input, orders }) => {
      const order = orders.find(item => item.brokerOrderId === input.brokerOrderId)
      order.type = "MARKET"
      return {
        ok: true,
        mutationOutcome: "CONFIRMED",
      }
    },
  })
  const result = await merge({ state })

  assert.equal(result.error.code, "TRADING_CONSOLE_MERGE_CANCELLATION_UNVERIFIED")
  assert.equal(state.calls.some(call => call[0] === "submit"), false)
})

test("stops when original source quantity changes in cancellation readback", async () => {
  const state = fixture({
    cancel: async ({ input, orders }) => {
      const order = orders.find(item => item.brokerOrderId === input.brokerOrderId)
      order.originalQuantity = "11"
      return {
        ok: true,
        mutationOutcome: "CONFIRMED",
      }
    },
  })
  const result = await merge({ state })

  assert.equal(result.error.code, "TRADING_CONSOLE_MERGE_SOURCE_FILLED_DURING_CANCEL")
  assert.equal(state.calls.some(call => call[0] === "submit"), false)
})

test("requires private-session reconciliation and mutation authorization before broker access", async () => {
  const state = fixture()
  state.port.isMutationReady = false
  const result = await merge({ state })

  assert.equal(result.error.code, "TRADING_CONSOLE_MERGE_MUTATION_NOT_READY")
  assert.deepEqual(state.calls, [])
})
