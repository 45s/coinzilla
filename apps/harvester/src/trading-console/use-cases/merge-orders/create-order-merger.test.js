import assert from "node:assert/strict"
import test from "node:test"
import { createOrderMerger } from "./create-order-merger.js"

const marketRules = {
  symbol: "ADAUSDT",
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

function createSubmitOrder({ orders, calls, submit }) {
  return async function submitOrder(input) {
    calls.push(["submit", input])
    if (submit) {
      return submit(input)
    }
    return {
      ok: true,
      mutationOutcome: "CONFIRMED",
      orderOutcome: "CONFIRMED",
      data: {
        brokerOrderId: "replacement",
        providerInstanceId: orders[0].providerInstanceId,
        accountId: orders[0].accountId,
        environment: orders[0].environment,
        symbol: input.symbol,
        side: input.side,
        type: input.orderType,
        originalQuantity: input.quantity,
        limitPrice: input.price,
        timeInForce: input.timeInForce,
        expiryTime: input.expiryTime,
        executionPolicy: input.executionPolicy,
      },
    }
  }
}

function createMergeOrderReadOperations({ orders, calls, onRead }) {
  return {
    async listMergeableOrders({ symbol }) {
      calls.push(["listMergeable", symbol])
      return {
        ok: true,
        data: orders.filter(order => order.symbol === symbol && order.status === "OPEN"),
      }
    },
    async readOrders({ sourceOrderIds }) {
      calls.push(["read", [...sourceOrderIds]])
      onRead?.({
        orders,
        calls,
      })
      return {
        ok: true,
        data: orders
          .filter(order => sourceOrderIds.includes(order.brokerOrderId))
          .map(order => ({ ...order })),
      }
    },
    async readMarketRules({ symbol }) {
      calls.push(["rules", symbol])
      return {
        ok: true,
        data: { ...marketRules },
      }
    },
  }
}

function createCancelOrder({ orders, calls, cancel }) {
  return async function cancelOrder(input) {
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
  }
}

function fixture({ cancel, submit, onRead } = {}) {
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
    isMutationReady: () => true,
    ...createMergeOrderReadOperations({
      orders,
      calls,
      onRead,
    }),
    cancelOrder: createCancelOrder({
      orders,
      calls,
      cancel,
    }),
    submitOrder: createSubmitOrder({
      orders,
      calls,
      submit,
    }),
  }
  return {
    orders,
    calls,
    port,
  }
}

function createMerger(state) {
  return createOrderMerger({ port: state.port })
}

function preview({ state, sourceOrderIds = ["1", "2", "3"] } = {}) {
  return createMerger(state).previewOrders({ sourceOrderIds })
}

function merge({ state, overrides = {} } = {}) {
  return createMerger(state).mergeOrders({
    sourceOrderIds: ["1", "2", "3"],
    confirmation: "MERGE SELECTED ORDERS",
    ...overrides,
  })
}

test("previews authoritative broker orders and market rules without trusting browser order data", async () => {
  const state = fixture()
  const result = await preview({ state })

  assert.equal(result.ok, true)
  assert.deepEqual(result.data.sourceOrders.map(order => order.brokerOrderId), ["1", "2", "3"])
  assert.equal(result.data.replacement.quantity, "30")
  assert.equal(result.data.replacement.price, "2")
  assert.deepEqual(state.calls, [
    ["read", ["1", "2", "3"]],
    ["rules", "ADAUSDT"],
  ])
})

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

test("passes the selected order side into authoritative market-rule preflight", async () => {
  const state = fixture()
  let observedSide
  const readMarketRules = state.port.readMarketRules
  state.port.readMarketRules = async input => {
    observedSide = input.side
    return readMarketRules(input)
  }

  const result = await preview({ state })

  assert.equal(result.ok, true)
  assert.equal(observedSide, "SELL", "Dynamic Binance price bounds must be resolved for the selected order side.")
})

test("rejects fewer than two or duplicate source IDs before broker access", async () => {
  const state = fixture()
  const one = await preview({
    state,
    sourceOrderIds: ["1"],
  })
  const duplicate = await preview({
    state,
    sourceOrderIds: ["1", "1"],
  })

  assert.equal(one.error.code, "TRADING_CONSOLE_MERGE_SELECTION_INVALID")
  assert.equal(duplicate.error.code, "TRADING_CONSOLE_MERGE_SELECTION_INVALID")
  assert.deepEqual(state.calls, [])
})

test("requires explicit confirmation and performs no broker operations", async () => {
  const state = fixture()
  const result = await merge({
    state,
    overrides: { confirmation: undefined },
  })

  assert.equal(result.error.code, "TRADING_CONSOLE_MERGE_CONFIRMATION_REQUIRED")
  assert.deepEqual(state.calls, [])
})

test("requires private-session reconciliation and mutation authorization before broker access", async () => {
  const state = fixture()
  state.port.isMutationReady = () => false
  const result = await merge({ state })

  assert.equal(result.error.code, "TRADING_CONSOLE_MERGE_MUTATION_NOT_READY")
  assert.deepEqual(state.calls, [])
})

test("stops before cancellation when a source changes after the authoritative selection read", async () => {
  let reads = 0
  const state = fixture({
    onRead: ({ orders }) => {
      reads += 1
      if (reads === 2) {
        orders[0].remainingQuantity = "9"
      }
    },
  })
  const result = await merge({ state })

  assert.equal(result.error.code, "TRADING_CONSOLE_MERGE_SOURCE_ORDERS_CHANGED")
  assert.equal(state.calls.some(call => call[0] === "cancel"), false)
  assert.equal(state.calls.some(call => call[0] === "submit"), false)
})

test("stops before replacement when a cancellation outcome is unknown", async () => {
  const state = fixture({
    cancel: async () => ({
      ok: false,
      mutationOutcome: "OUTCOME_UNKNOWN",
    }),
  })
  const result = await merge({ state })

  assert.equal(result.error.code, "TRADING_CONSOLE_MERGE_CANCELLATION_OUTCOME_UNKNOWN")
  assert.equal(result.mutationOutcome, "UNKNOWN")
  assert.equal(state.calls.some(call => call[0] === "submit"), false)
})

test("stops before replacement when an order remains open after cancellation", async () => {
  const state = fixture()
  state.port.cancelOrder = async input => {
    state.calls.push(["cancel", input.brokerOrderId])
    return {
        ok: true,
        mutationOutcome: "CONFIRMED",
      }
  }
  const result = await merge({ state })

  assert.equal(result.error.code, "TRADING_CONSOLE_MERGE_CANCELLATION_UNVERIFIED")
  assert.equal(state.calls.some(call => call[0] === "submit"), false)
})

test("stops when a source partially fills during cancellation", async () => {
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
  const result = await merge({ state })

  assert.equal(result.error.code, "TRADING_CONSOLE_MERGE_SOURCE_FILLED_DURING_CANCEL")
  assert.equal(result.mutationOutcome, "UNKNOWN")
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
  assert.equal(state.calls.filter(call => call[0] === "read").length, 2)
  assert.equal(state.calls.some(call => call[0] === "submit"), false)
})

test("stops when immutable order type changes in cancellation readback", async () => {
  const state = fixture({
    cancel: async ({ input, orders }) => {
      orders.find(item => item.brokerOrderId === input.brokerOrderId).type = "MARKET"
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

test("does not retry an unknown replacement submission outcome", async () => {
  const state = fixture({
    submit: async () => { throw new Error("connection lost") },
  })
  const result = await merge({ state })

  assert.equal(result.mutationOutcome, "UNKNOWN")
  assert.equal(result.error.code, "TRADING_CONSOLE_MERGE_REPLACEMENT_OUTCOME_UNKNOWN")
  assert.equal(state.calls.filter(call => call[0] === "submit").length, 1)
})

test("rejects a second merge while the first merge is in flight", async () => {
  let releaseCancel
  const cancelGate = new Promise(resolve => { releaseCancel = resolve })
  const state = fixture({
    cancel: async () => {
      await cancelGate
      return {
        ok: true,
        mutationOutcome: "CONFIRMED",
      }
    },
  })
  const merger = createMerger(state)
  const first = merger.mergeOrders({
    sourceOrderIds: ["1", "2", "3"],
    confirmation: "MERGE SELECTED ORDERS",
  })
  await new Promise(resolve => setImmediate(resolve))
  const second = await merger.mergeOrders({
    sourceOrderIds: ["1", "2", "3"],
    confirmation: "MERGE SELECTED ORDERS",
  })
  releaseCancel()
  const firstResult = await first

  assert.equal(second.error.code, "TRADING_CONSOLE_MERGE_IN_PROGRESS")
  assert.equal(firstResult.ok, true)
})

test("treats a thrown cancellation transport failure as an unknown outcome", async () => {
  const state = fixture({
    cancel: async () => { throw new Error("connection lost") },
  })
  const result = await merge({ state })

  assert.equal(result.error.code, "TRADING_CONSOLE_MERGE_CANCELLATION_OUTCOME_UNKNOWN")
  assert.equal(state.calls.some(call => call[0] === "submit"), false)
})

test("does not report success when canonical replacement readback differs from the requested order", async () => {
  const state = fixture({
    submit: async input => ({
      ok: true,
      mutationOutcome: "CONFIRMED",
      orderOutcome: "CONFIRMED",
      data: {
        brokerOrderId: "replacement",
        providerInstanceId: "provider-a",
        accountId: "account-a",
        environment: "testnet",
        symbol: input.symbol,
        side: input.side,
        type: input.orderType,
        originalQuantity: input.quantity,
        limitPrice: "999",
        timeInForce: input.timeInForce,
      },
    }),
  })
  const result = await merge({ state })

  assert.equal(result.ok, false)
  assert.equal(result.error.code, "TRADING_CONSOLE_MERGE_REPLACEMENT_OUTCOME_UNKNOWN")
  assert.equal(result.mutationOutcome, "UNKNOWN")
})

test("preserves NOT_IMPLEMENTED when the provider cannot read selected orders", async () => {
  const state = fixture()
  state.port.readOrders = async () => ({
    ok: false,
    errors: [{
      code: "NOT_IMPLEMENTED",
      message: "Authoritative order readback is not implemented.",
    }],
  })
  const result = await preview({ state })

  assert.equal(result.ok, false)
  assert.equal(result.error.code, "NOT_IMPLEMENTED")
  assert.match(result.error.message, /not implemented/)
  assert.deepEqual(state.calls, [])
})

test("preserves NOT_IMPLEMENTED when the provider cannot list mergeable orders", async () => {
  const state = fixture()
  state.port.listMergeableOrders = async () => ({
    ok: false,
    errors: [{
      code: "NOT_IMPLEMENTED",
      message: "Mergeable-order listing is not implemented.",
    }],
  })
  const result = await createMerger(state).listMergeableOrders({ symbol: "ADAUSDT" })

  assert.equal(result.ok, false)
  assert.equal(result.error.code, "NOT_IMPLEMENTED")
  assert.match(result.error.message, /not implemented/)
})

test("rejects selected orders without provider and account identity before preview", async () => {
  const state = fixture()
  state.orders[0].accountId = ""

  const result = await preview({ state })

  assert.equal(result.ok, false, "Orders without a complete account identity must not be previewed.")
  assert.equal(
    result.error.code,
    "TRADING_CONSOLE_MERGE_PREFLIGHT_INVALID",
    "Missing provider/account/environment identity must fail the authoritative preflight.",
  )
  assert.deepEqual(
    state.calls,
    [["read", ["1", "2", "3"]]],
    "Market rules must not be read after an incomplete order identity is detected.",
  )
})
