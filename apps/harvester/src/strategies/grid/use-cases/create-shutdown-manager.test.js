import test from "node:test"
import assert from "node:assert/strict"
import { createGridSettings } from "../domain/settings.js"
import { createGridRuntimeState } from "./runtime-state.js"
import {
  GridRuntimeError,
  GRID_RUNTIME_ERROR_CODES,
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

import { createGridShutdownManager } from "./create-shutdown-manager.js"

test("clears owned orders and pending reconciliation only after authoritative shutdown proof", async () => {
  let cancellationInput
  const records = []
  const context = createContext({
    logger: {
      debug: (record) => records.push(record),
      info: () => {},
      warn: () => {},
      error: () => {},
    },
    cancelOwnedOrders: async (input) => {
      cancellationInput = input
      return {
        ok: true,
        reconciled: true,
        remainingOrders: [],
        unresolvedOrders: [],
        remainingFillReconciliation: [],
        unresolvedSubmission: false,
      }
    },
  })
  context.levelsInfo.get("11").orders.push({
    id: "buy-11",
    side: "BUY",
    price: 11,
  })
  context.submissionUnresolved = true
  context.pendingFillReconciliation.add("buy-11")
  const manager = createGridShutdownManager({ context })

  const result = await manager.stop()

  assert.equal(result.stopped, true)
  assert.equal(result.canceledOrders, 1)
  assert.equal(cancellationInput.unresolvedSubmission, true)
  assert.deepEqual(cancellationInput.fillReconciliationPending, ["buy-11"])
  assert.equal(context.submissionUnresolved, false)
  assert.equal(context.pendingFillReconciliation.size, 0)
  assert.deepEqual(context.levelsInfo.get("11").orders, [])
  const messages = records.map((record) => record.message)
  for (const message of [
    "GRID_ORDER_TRACE shutdown.input",
    "GRID_ORDER_TRACE shutdown.cancellation.input",
    "GRID_ORDER_TRACE shutdown.cancellation.output",
    "GRID_ORDER_TRACE shutdown.output",
  ]) {
    assert.ok(messages.includes(message), `Expected Grid shutdown trace stage ${message}.`)
  }
  assert.ok(
    records.filter((record) => /(?:decision|output|failure|skipped)$/.test(record.message?.replace("GRID_ORDER_TRACE ", "")))
      .every((record) => typeof record.REASON === "string"),
    "Every Grid shutdown decision/output trace must include a human-readable REASON.",
  )
})


test("types and traces a thrown Grid shutdown reconciliation failure", async () => {
  const records = []
  const brokerError = new Error("Broker reconciliation request failed.")
  const context = createContext({
    logger: {
      debug: (record) => records.push(record),
      info: () => {},
      warn: () => {},
      error: () => {},
    },
    cancelOwnedOrders: async () => {
      throw brokerError
    },
  })
  context.levelsInfo.get("11").orders.push({
    id: "buy-shutdown-failure",
    side: "BUY",
    price: "11",
  })
  const manager = createGridShutdownManager({ context })

  await assert.rejects(
    manager.stop(),
    (error) => error instanceof GridRuntimeError &&
      error.code === GRID_RUNTIME_ERROR_CODES.RECONCILIATION_NOT_ACKNOWLEDGED &&
      error.cause === brokerError,
  )

  const failure = records.find((record) =>
    record.message === "GRID_ORDER_TRACE shutdown.cancellation.failure")
  assert.ok(failure)
  assert.equal(failure.reasonCode, GRID_RUNTIME_ERROR_CODES.RECONCILIATION_NOT_ACKNOWLEDGED)
  assert.equal(typeof failure.REASON, "string")
})
