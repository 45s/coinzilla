import test from "node:test"
import assert from "node:assert/strict"
import { createGridSettings } from "../domain/settings.js"
import {
  GRID_CALCULATION_ERROR_CODES,
  GridCalculationError,
} from "../domain/calculation-error.js"
import { createGridRuntimeState } from "./runtime-state.js"
import {
  GRID_RUNTIME_ERROR_CODES,
  GridRuntimeError,
} from "../domain/runtime-error.js"

function createContext(overrides = {}) {
  const settings = createGridSettings({
    minRangePrice: "10",
    maxRangePrice: "14",
    levels: 4,
    investmentLimit: "80",
    symbol: "TESTUSDT",
    
    
    pricePrecision: 4,
    quantityPrecision: 2,
    settingsId: "grid-manager-test",
  })
  return createGridRuntimeState({
    settings,
    submitLimitOrder: async (order) => ({
      ...order,
      id: "order-1",
    }),
    cancelOwnedOrders: async () => ({
      ok: true,
      reconciled: true,
      remainingOrders: [],
      unresolvedOrders: [],
    }),
    isTradingReady: () => true,
    ...overrides,
  })
}

import { createGridOrderManager } from "./create-order-manager.js"

test("submits and records one owned Grid BUY per price level", async () => {
  const submitted = []
  const context = createContext({
    submitLimitOrder: async (order) => {
      submitted.push(order)
      return {
        ...order,
        id: "buy-11",
      }
    },
  })
  const manager = createGridOrderManager({ context })

  const first = await manager.placeOrder({
    side: "BUY",
    price: "11",
  })
  const duplicate = await manager.placeOrder({
    side: "BUY",
    price: "11",
  })

  assert.equal(first.id, "buy-11")
  assert.equal(duplicate.alreadyPresent, true)
  assert.equal(duplicate.order.id, "buy-11")
  assert.equal(submitted.length, 1)
  assert.equal(submitted[0].quantity, "1.81",
    "A BUY at price 11 must use its own investmentLimit / levels allocation, not a shared quantity sized for the highest level.")
  assert.deepEqual(
    context.levelsInfo.get("11").orders.map((item) => item.id),
    ["buy-11"],
  )
})
test("does not treat a client order id as a broker submission acknowledgement", async () => {
  const context = createContext({
    submitLimitOrder: async () => ({
      clientOrderId: "client-buy-11",
    }),
  })
  const manager = createGridOrderManager({ context })

  const result = await manager.placeOrder({
    side: "BUY",
    price: "11",
  })

  assert.equal(result.unknown, true)
  assert.equal(result.deferred, true)
  assert.ok(result.error instanceof GridRuntimeError)
  assert.equal(result.error.code, GRID_RUNTIME_ERROR_CODES.ORDER_ACKNOWLEDGEMENT_IDENTITY_MISSING)
  assert.equal(context.submissionUnresolved, true)
  assert.deepEqual(context.unresolvedSubmissionOrder, {
    side: "BUY",
    price: "11",
    clientOrderId: "client-buy-11",
  })
})


test("rejects invalid order sides and prices outside configured levels", async () => {
  const context = createContext()
  const manager = createGridOrderManager({ context })

  await assert.rejects(
    manager.placeOrder({
      side: "HOLD",
      price: "11",
    }),
    (error) => error instanceof GridCalculationError
      && error.code === GRID_CALCULATION_ERROR_CODES.INVALID_ORDER_SIDE,
  )
  await assert.rejects(
    manager.placeOrder({
      side: "BUY",
      price: "9",
    }),
    (error) => error instanceof GridCalculationError
      && error.code === GRID_CALCULATION_ERROR_CODES.ORDER_LEVEL_NOT_CONFIGURED,
  )
})

test("does not submit when runtime is stopped, unresolved, or not trading-ready", async () => {
  for (const blockedState of [
    "stopped",
    "stopping",
    "submissionUnresolved",
    "notTradingReady",
  ]) {
    let submissions = 0
    const context = createContext({
      submitLimitOrder: async () => {
        submissions += 1
        return { id: "unused-order" }
      },
    })
    if (blockedState === "notTradingReady") {
      context.isTradingReady = () => false
    } else {
      context[blockedState] = true
    }
    const manager = createGridOrderManager({ context })

    const result = await manager.placeOrder({
      side: "BUY",
      price: "11",
    })

    assert.equal(result, undefined)
    assert.equal(submissions, 0)
  }
})

test("defers a duplicate BUY while its submission is in flight", async () => {
  const context = createContext()
  context.processing.add("11_BUY")
  const manager = createGridOrderManager({ context })

  const result = await manager.placeOrder({
      side: "BUY",
      price: "11",
    })

  assert.deepEqual(result, {
    deferred: true,
    reason: "same-side-order-submission-in-flight",
  })
})

test("defers an existing BUY while its fill reconciliation is pending", async () => {
  const context = createContext({
    submitLimitOrder: async (order) => ({
      ...order,
      id: "buy-11",
    }),
  })
  const manager = createGridOrderManager({ context })
  await manager.placeOrder({
      side: "BUY",
      price: "11",
    })
  context.pendingFilledOrders.set("buy-11", true)

  const result = await manager.placeOrder({
      side: "BUY",
      price: "11",
    })

  assert.deepEqual(result, {
    deferred: true,
    reason: "existing-order-fill-reconciliation-pending",
  })
})

test("does not mark a definite submission rejection as unresolved", async () => {
  const context = createContext({
    submitLimitOrder: async () => ({ rejected: true }),
  })
  const manager = createGridOrderManager({ context })

  const result = await manager.placeOrder({
      side: "BUY",
      price: "11",
    })

  assert.equal(result.rejected, true)
  assert.ok(result.error instanceof GridRuntimeError)
  assert.equal(result.error.code, GRID_RUNTIME_ERROR_CODES.ORDER_SUBMISSION_REJECTED)
  assert.equal(context.submissionUnresolved, false)
})

test("retains broker identity when a submission outcome is unknown", async () => {
  const unknown = Object.assign(new Error("submission response lost"), {
    code: "UNKNOWN_SUBMISSION_OUTCOME",
    brokerOrderId: "broker-unknown",
  })
  const context = createContext({
    submitLimitOrder: async () => { throw unknown },
  })
  const manager = createGridOrderManager({ context })

  const result = await manager.placeOrder({
      side: "BUY",
      price: "11",
    })

  assert.equal(result.unknown, true)
  assert.equal(result.deferred, true)
  assert.equal(result.reasonCode, GRID_RUNTIME_ERROR_CODES.ORDER_SUBMISSION_OUTCOME_UNKNOWN)
  assert.equal(context.submissionUnresolved, true)
  assert.deepEqual(context.unresolvedSubmissionOrder, {
    side: "BUY",
    price: "11",
    brokerOrderId: "broker-unknown",
  })
})


test("traces validation, submission, acknowledgement and outcome at DEBUG", async () => {
  const records = []
  const context = createContext({
    logger: {
      debug: (record) => records.push(record),
      info: () => {},
      warn: () => {},
      error: () => {},
    },
  })
  const manager = createGridOrderManager({ context })

  const result = await manager.placeOrder({
    side: "BUY",
    price: "11",
  })

  assert.equal(result.id, "order-1")
  const messages = records.map((record) => record.message)
  for (const message of [
    "GRID_ORDER_TRACE order.decision.input",
    "GRID_ORDER_TRACE order.validation.input",
    "GRID_ORDER_TRACE order.validation.output",
    "GRID_ORDER_TRACE order.duplicate_check.output",
    "GRID_ORDER_TRACE order.submission.input",
    "GRID_ORDER_TRACE order.submission.output",
    "GRID_ORDER_TRACE order.acknowledgement.output",
    "GRID_ORDER_TRACE order.decision.output",
  ]) {
    assert.ok(messages.includes(message), `Expected Grid order trace stage ${message}.`)
  }
  assert.ok(
    records.filter((record) => /(?:decision|output|failure|skipped)$/.test(record.message?.replace("GRID_ORDER_TRACE ", "")))
      .every((record) => typeof record.REASON === "string"),
    "Every Grid order decision/output trace must include a human-readable REASON.",
  )
})


test("wraps definite broker rejection in a Grid-specific error and preserves its cause", async () => {
  const brokerError = Object.assign(new Error("Exchange filter rejected the order."), {
    code: "DEFINITE_EXCHANGE_FILTER_REJECTED",
  })
  const context = createContext({
    submitLimitOrder: async () => {
      throw brokerError
    },
  })
  const manager = createGridOrderManager({ context })

  const result = await manager.placeOrder({
    side: "BUY",
    price: "11",
  })

  assert.equal(result.rejected, true)
  assert.ok(result.error instanceof GridRuntimeError)
  assert.equal(result.error.code, GRID_RUNTIME_ERROR_CODES.ORDER_SUBMISSION_REJECTED)
  assert.equal(result.error.cause, brokerError)
  assert.equal(context.submissionUnresolved, false)
})


test("types a port-returned unknown Grid submission and retains its client identity", async () => {
  const brokerError = Object.assign(new Error("Broker acknowledgement was not received."), {
    code: "ACK_TIMEOUT",
  })
  const context = createContext({
    submitLimitOrder: async () => ({
      unknown: true,
      deferred: true,
      clientOrderId: "grid-client-unknown",
      error: brokerError,
    }),
  })
  const manager = createGridOrderManager({ context })

  const result = await manager.placeOrder({
    side: "BUY",
    price: "11",
  })

  assert.equal(result.unknown, true)
  assert.ok(result.error instanceof GridRuntimeError)
  assert.equal(result.error.code, GRID_RUNTIME_ERROR_CODES.ORDER_SUBMISSION_OUTCOME_UNKNOWN)
  assert.equal(result.error.cause, brokerError)
  assert.equal(context.submissionUnresolved, true)
  assert.deepEqual(context.unresolvedSubmissionOrder, {
    side: "BUY",
    price: "11",
    clientOrderId: "grid-client-unknown",
  })
})
