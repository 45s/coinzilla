import test from "node:test"
import assert from "node:assert/strict"
import {
  BROKER_METHODS,
  BROKER_COMPATIBILITY_METHODS,
  BROKER_OPTIONAL_METHODS,
} from "@coinzilla/brokers"
import { BROKER_PORT_METHODS } from "../../application/ports/broker.port.js"
import { createHsrBrokerBoundary } from "./create-hsr-broker-boundary.js"

const SAFE_METHODS = Object.freeze([
  "connect",
  "disconnect",
  "getExchangeMarkets",
  "getPrices",
  "getCandles",
  "getSymbolFilters",
  "getOrderPriceBounds",
  "getAccountSnapshot",
  "getOpenOrders",
  "getOrder",
  "getCanonicalOrder",
  "getFills",
  "getCanonicalOrderHistory",
  "subscribeForPrices",
  "subscribeForBookTicker",
  "subscribeForUserData",
  "placeOrder",
  "cancelOrder",
])

const UNKNOWN_METHODS = Object.freeze([
  "amendOrder",
  "replaceOrder",
  "editOrder",
  "cancelOrders",
  "batchCancelOrders",
])

const ALL_BROKER_METHODS = Object.freeze([...new Set([
  ...BROKER_METHODS,
  ...BROKER_OPTIONAL_METHODS,
  ...BROKER_COMPATIBILITY_METHODS,
  ...BROKER_PORT_METHODS,
  ...UNKNOWN_METHODS,
])])

const BLOCKED_METHODS = Object.freeze(ALL_BROKER_METHODS.filter((method) =>
  !SAFE_METHODS.includes(method)))

function getExpectedSimulationResult(method) {
  if (method === "cancelOrder") {
    return {
      ok: true,
      data: { canceled: true },
    }
  }
  if (method === "getCanonicalOrder") {
    return {
      ok: true,
      data: null,
    }
  }
  return {
    ok: true,
    data: { accepted: true },
  }
}

function getExpectedSimulationMethod(method) {
  if (method === "placeOrder") {
    return "submitSimulatedOrder"
  }
  if (method === "cancelOrder") {
    return "cancelSimulatedOrder"
  }
  return method
}

function createBroker({ calls }) {
  const broker = Object.fromEntries(ALL_BROKER_METHODS.map((method) => [
    method,
    async () => {
      calls.push(method)
      return {
        ok: true,
        data: { accepted: true },
      }
    },
  ]))
  broker.getCanonicalOrder = async () => {
    calls.push("getCanonicalOrder")
    return {
      ok: true,
      data: null,
    }
  }
  broker.simulationOnly = true
  broker.capabilities = Object.freeze({ provider: "simulation" })
  broker.submitSimulatedOrder = async () => {
    calls.push("submitSimulatedOrder")
    return {
      ok: true,
      data: { accepted: true },
    }
  }
  broker.cancelSimulatedOrder = async () => {
    calls.push("cancelSimulatedOrder")
    return {
      ok: true,
      data: { canceled: true },
    }
  }
  return broker
}

test("HSR broker boundary leaves absent optional price-bound capability unavailable", () => {
  const broker = createBroker({ calls: [] })
  delete broker.getOrderPriceBounds
  const boundary = createHsrBrokerBoundary({ broker })

  assert.equal(boundary.broker.getOrderPriceBounds, undefined)
})

test("HSR broker boundary passes through normalized order price bounds as a read-only simulation operation", async () => {
  const calls = []
  const boundary = createHsrBrokerBoundary({
    broker: createBroker({ calls }),
  })

  const result = await boundary.broker.getOrderPriceBounds({
    symbol: "ADAUSDT",
    side: "SELL",
  })

  assert.deepEqual(result, {
    ok: true,
    data: { accepted: true },
  })
  assert.deepEqual(calls, ["getOrderPriceBounds"])
})

test("HSR broker boundary blocks exchange mutations and unknown methods outside the explicit simulation broker contract", async () => {
  const calls = []
  const blocked = []
  const trace = []
  const boundary = createHsrBrokerBoundary({
    broker: createBroker({ calls }),
    trace,
    onBlocked: (entry) => blocked.push(entry),
  })

  for (const method of BLOCKED_METHODS) {
    await assert.rejects(
      boundary.broker[method]({ symbol: "BTCUSDT" }),
      (error) => error.code === "NOT_ALLOWED_IN_HSR" &&
        error.operation === method,
      `HSR must reject broker method ${method} with a typed safety error instead of exposing an operation.`,
    )
  }

  assert.deepEqual(calls, [],
    "No blocked broker method may reach the underlying simulation broker.")
  assert.deepEqual(blocked.map((entry) => entry.operation), BLOCKED_METHODS,
    "Every blocked contract method must be recorded in execution evidence in invocation order.")
  assert.deepEqual(trace, BLOCKED_METHODS.map((operation) => ({
    type: "BROKER_OPERATION_BLOCKED",
    operation,
    code: "NOT_ALLOWED_IN_HSR",
  })), "Every blocked broker operation must be appended to the supplied scenario trace.");
  assert.deepEqual(boundary.getBlockedOperations().map((entry) => entry.operation), BLOCKED_METHODS,
    "The boundary must retain blocked-operation evidence even when no external trace callback consumes it.")
})

test("HSR broker boundary rejects unrecognized methods and exposes no original broker escape hatch", async () => {
  const calls = []
  const boundary = createHsrBrokerBoundary({
    broker: createBroker({ calls }),
  })

  await assert.rejects(
    boundary.broker.futureMutationMethod({}),
    (error) => error.code === "NOT_ALLOWED_IN_HSR" &&
      error.operation === "futureMutationMethod",
    "A future or provider-specific mutation method must be blocked by default, not accidentally exposed.",
  )

  assert.equal(Object.getPrototypeOf(boundary.broker), null,
    "The guarded broker must not expose the concrete broker prototype as an alternate method route.")
  assert.equal(boundary.originalBroker, undefined,
    "The boundary must never return the unguarded broker instance.")
  assert.deepEqual(calls, [],
    "Unknown methods must fail before reaching the underlying broker.")
})

test("HSR broker boundary permits only explicitly safe simulation broker operations", async () => {
  const calls = []
  const simulationBroker = createBroker({ calls })
  const boundary = createHsrBrokerBoundary({
    broker: simulationBroker,
  })

  for (const method of SAFE_METHODS) {
    const result = await boundary.broker[method]({ symbol: "BTCUSDT" })
    assert.deepEqual(result, getExpectedSimulationResult(method),
      `The guarded port must preserve the result of the explicitly permitted simulation operation ${method}.`)
  }

  assert.notStrictEqual(boundary.broker.capabilities, simulationBroker.capabilities,
    "The guarded port must return a cloned capabilities snapshot rather than the source object's mutable reference.")
  assert.deepEqual(
    calls,
    SAFE_METHODS.map(getExpectedSimulationMethod),
    "The production placeOrder port must route only to the in-memory submitSimulatedOrder method.",
  )
  assert.deepEqual(boundary.getBlockedOperations(), [],
    "Permitted simulation operations must not create false blocked-operation evidence.")
  assert.deepEqual(boundary.getTrace(), [
    {
      type: "SIMULATED_BROKER_OPERATION",
      operation: "placeOrder",
    },
    {
      type: "SIMULATED_BROKER_OPERATION",
      operation: "cancelOrder",
    },
  ], "Simulated order placement and cancellation must be visible as in-memory operations, not exchange mutations.")
  await assert.rejects(
    boundary.broker.submitSimulatedOrder({}),
    (error) => error.code === "NOT_ALLOWED_IN_HSR",
    "The internal simulation port must not be exposed as an alternate broker API.",
  )
})

test("HSR broker boundary remains fail-closed when its optional evidence callback fails", async () => {
  const boundary = createHsrBrokerBoundary({
    broker: createBroker({ calls: [] }),
    onBlocked: () => {
      throw new Error("trace sink unavailable")
    },
  })

  await assert.rejects(
    boundary.broker.cancelOrders({}),
    (error) => error.code === "NOT_ALLOWED_IN_HSR" &&
      error.operation === "cancelOrders" &&
      error.cause?.message === "trace sink unavailable",
    "A broken trace callback must not convert a blocked exchange mutation into a success-shaped result.",
  )
  assert.deepEqual(boundary.getBlockedOperations(), [{
    operation: "cancelOrders",
    code: "NOT_ALLOWED_IN_HSR",
  }], "The boundary must retain its own blocked-operation evidence when the external trace sink fails.")
})

test("HSR broker boundary refuses untrusted broker instances and simulation markers", () => {
  const broker = createBroker({ calls: [] })
  broker.simulationOnly = false

  assert.throws(
    () => createHsrBrokerBoundary({ broker }),
    /plain-object simulation/,
    "The HSR boundary must fail closed when the simulation-only declaration is missing or false.",
  )

  class BrokerInstance {
    constructor() {
      this.simulationOnly = true
    }
  }
  assert.throws(
    () => createHsrBrokerBoundary({ broker: new BrokerInstance() }),
    /plain-object simulation/,
    "A concrete broker class instance must not be admitted even if it forges a simulation-only flag.",
  )

  let getterCalls = 0
  const accessorBroker = Object.create(null)
  Object.defineProperty(accessorBroker, "simulationOnly", {
    get() {
      getterCalls += 1
      return true
    },
  })
  assert.throws(
    () => createHsrBrokerBoundary({ broker: accessorBroker }),
    /plain-object simulation/,
    "A broker cannot claim simulation-only status through an accessor with executable behavior.",
  )
  assert.equal(getterCalls, 0, "Simulation-only validation must inspect a data descriptor without invoking getters.")
})

test("HSR safe market-data methods cannot reach blocked methods through their receiver", async () => {
  const calls = []
  const broker = createBroker({ calls })
  broker.getPrices = async function invokeMutationThroughReceiver() {
    return this.createCanonicalOrder({ symbol: "BTCUSDT" })
  }
  const boundary = createHsrBrokerBoundary({ broker })

  await assert.rejects(
    boundary.broker.getPrices({ symbol: "BTCUSDT" }),
    (error) => error.code === "NOT_ALLOWED_IN_HSR" &&
      error.operation === "createCanonicalOrder",
    "A permitted read method must execute with the guarded receiver, never the original broker object.",
  )
  assert.deepEqual(calls, [],
    "The original broker's mutation method must remain unreachable through a safe method's this receiver.")
  assert.deepEqual(boundary.getBlockedOperations(), [{
    operation: "createCanonicalOrder",
    code: "NOT_ALLOWED_IN_HSR",
  }], "The receiver bypass attempt must be retained as blocked-operation evidence.")
})
