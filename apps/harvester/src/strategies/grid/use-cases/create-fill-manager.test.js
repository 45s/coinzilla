import test from "node:test"
import assert from "node:assert/strict"
import { createGridSettings } from "../domain/settings.js"
import {
  GRID_CALCULATION_ERROR_CODES,
  GridCalculationError,
} from "../domain/calculation-error.js"
import { createGridRuntimeState } from "./runtime-state.js"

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

import { createGridFillManager } from "./create-fill-manager.js"

function createOwnedFillOrderEvent() {
  return {
    executedOrder: {
      symbol: "TESTUSDT",
      status: "FILLED",
      side: "BUY",
      orderId: "buy-1",
      executedQuantity: {
        amount: "1",
      },
    },
    fill: {
      id: "fill-1",
      market: {
        baseAsset: {
          id: "BASE",
        },
      },
      quantity: {
        amount: "1",
      },
      quoteQuantity: {
        amount: "11",
      },
      commissions: [],
      commissionStatus: "COMPLETE",
    },
  }
}

function assertGridFillTraceRecords(records) {
  const messages = records.map((record) => record.message)
  const expectedMessages = [
    "GRID_ORDER_TRACE order_event.input",
    "GRID_ORDER_TRACE fill.accumulation.input",
    "GRID_ORDER_TRACE fill.accumulation.output",
    "GRID_ORDER_TRACE fill.replacement_plan.input",
    "GRID_ORDER_TRACE fill.replacement_plan.output",
    "GRID_ORDER_TRACE fill.replacement_submission.input",
    "GRID_ORDER_TRACE fill.replacement_submission.output",
    "GRID_ORDER_TRACE fill.replacement.decision",
    "GRID_ORDER_TRACE order_event.output",
  ]
  for (const message of expectedMessages) {
    assert.ok(messages.includes(message), `Expected Grid fill trace stage ${message}.`)
  }
  const decisionRecords = records.filter((record) =>
    /(?:decision|output|failure|skipped)$/.test(record.message?.replace("GRID_ORDER_TRACE ", "")))
  assert.ok(
    decisionRecords.every((record) => typeof record.REASON === "string"),
    "Every Grid fill decision/output trace must include a human-readable REASON.",
  )
}

test("applies a canonical owned fill and submits its paired Grid order", async () => {
  const records = []
  const context = createContext({
    logger: {
      debug: (record) => records.push(record),
      info: () => {},
      warn: () => {},
      error: () => {},
    },
  })
  context.levelsInfo.get("11").orders.push({
    id: "buy-1",
    side: "BUY",
    price: "11",
  })
  const submitted = []
  const manager = createGridFillManager({
    context,
    placeOrder: async (order) => {
      submitted.push(order)
      return {
        id: "sell-1",
      }
    },
  })

  const result = await manager.observeOrder(createOwnedFillOrderEvent())

  assert.equal(result.matched, true)
  assert.deepEqual(submitted, [
    {
      side: "SELL",
      price: "12",
      quantity: "1",
    },
  ])
  assert.deepEqual(context.levelsInfo.get("11").orders, [])
  assertGridFillTraceRecords(records)
})


test("retains an owned filled order when paired replacement submission is rejected", async () => {
  const context = createContext()
  const ownedOrder = {
    id: "buy-rejected-replacement",
    side: "BUY",
    price: "11",
  }
  context.levelsInfo.get("11").orders.push(ownedOrder)
  const manager = createGridFillManager({
    context,
    placeOrder: async () => ({
      rejected: true,
      reason: "operator-gate-closed",
    }),
  })
  const result = await manager.observeOrder({
    executedOrder: {
      symbol: "TESTUSDT",
      status: "FILLED",
      side: "BUY",
      orderId: ownedOrder.id,
      executedQuantity: { amount: "1" },
    },
    fill: {
      id: "fill-rejected-replacement",
      market: { baseAsset: { id: "BASE" } },
      quantity: { amount: "1" },
      quoteQuantity: { amount: "11" },
      commissions: [],
      commissionStatus: "COMPLETE",
    },
  })
  assert.equal(result.matched, true)
  assert.equal(result.deferred, true)
  assert.equal(context.levelsInfo.get("11").orders[0], ownedOrder)
})

test("waits for complete commission evidence before replacing an owned filled order", async () => {
  const context = createContext()
  const ownedOrder = {
    id: "buy-pending-commission",
    side: "BUY",
    price: "11",
  }
  context.levelsInfo.get("11").orders.push(ownedOrder)
  const submitted = []
  const manager = createGridFillManager({
    context,
    placeOrder: async (order) => {
      submitted.push(order)
      return { id: "sell-after-commission" }
    },
  })
  const executedOrder = {
    symbol: "TESTUSDT",
    status: "FILLED",
    side: "BUY",
    orderId: ownedOrder.id,
    executedQuantity: { amount: "1" },
  }
  const pendingFill = {
    id: "fill-awaiting-commission",
    market: { baseAsset: { id: "BASE" } },
    quantity: { amount: "1" },
      quoteQuantity: { amount: "11" },
    commissions: [],
    commissionStatus: "PENDING",
  }

  const deferred = await manager.observeOrder({
    executedOrder,
    fill: pendingFill,
  })
  assert.equal(deferred.deferred, true)
  assert.equal(submitted.length, 0)
  assert.equal(context.pendingFillReconciliation.has(ownedOrder.id), true)

  const completed = await manager.observeOrder({
    executedOrder,
    fill: {
      ...pendingFill,
      commissionStatus: "COMPLETE",
      commissions: [{
        amount: {
          asset: { id: "BASE" },
          amount: "0.01",
        },
      }],
    },
  })
  assert.equal(completed.matched, true)
  assert.deepEqual(submitted, [{
    side: "SELL",
    price: "12",
    quantity: "0.99",
  }])
  assert.equal(context.pendingFillReconciliation.has(ownedOrder.id), false)
})

test("ignores non-owned, stopped, mismatched-symbol and incomplete execution events", async () => {
  const context = createContext()
  const manager = createGridFillManager({
    context,
    placeOrder: async () => {
      throw new Error("No order should be submitted")
    },
  })
  const baseOrder = {
    symbol: "TESTUSDT",
    status: "PARTIALLY_FILLED",
    side: "BUY",
    orderId: "unowned-order",
    executedQuantity: { amount: "1" },
  }

  assert.equal(await manager.observeOrder({
    executedOrder: baseOrder,
    fill: null,
  }), undefined)
  assert.equal(await manager.observeOrder({
    executedOrder: {
      ...baseOrder,
      symbol: "OTHERUSDT",
    },
    fill: null,
  }), undefined)
  assert.equal(await manager.observeOrder({
    executedOrder: {
      ...baseOrder,
      orderId: undefined,
      id: undefined,
      brokerOrderId: undefined,
      clientOrderId: undefined,
    },
    fill: null,
  }), undefined)
  context.stopped = true
  assert.equal(await manager.observeOrder({
    executedOrder: baseOrder,
    fill: null,
  }), undefined)
})


test("does not let a stale pending commission replay re-block a completed Grid fill", async () => {
  let ready = false
  const context = createContext({
    isTradingReady: () => ready,
  })
  const ownedOrder = {
    id: "buy-stale-pending-replay",
    side: "BUY",
    price: "11",
  }
  context.levelsInfo.get("11").orders.push(ownedOrder)
  const submitted = []
  const manager = createGridFillManager({
    context,
    placeOrder: async (order) => {
      submitted.push(order)
      return { id: "sell-after-stale-pending-replay" }
    },
  })
  const executedOrder = {
    symbol: "TESTUSDT",
    status: "FILLED",
    side: "BUY",
    orderId: ownedOrder.id,
    executedQuantity: { amount: "1" },
  }
  const completedFill = {
    id: "fill-stale-pending-replay",
    market: { baseAsset: { id: "BASE" } },
    quantity: { amount: "1" },
    quoteQuantity: { amount: "11" },
    commissions: [],
    commissionStatus: "COMPLETE",
  }

  const first = await manager.observeOrder({
    executedOrder,
    fill: completedFill,
  })
  assert.equal(first.deferred, true)
  assert.equal(context.pendingFillReconciliation.has(ownedOrder.id), false)

  await manager.observeOrder({
    executedOrder,
    fill: {
      ...completedFill,
      commissionStatus: "PENDING",
    },
  })
  assert.equal(context.pendingFillReconciliation.has(ownedOrder.id), false,
    "A stale non-authoritative status must not override already completed canonical commission evidence.")

  ready = true
  await manager.processPendingFilledOrders()
  assert.equal(submitted.length, 1)
  assert.deepEqual(submitted[0], {
    side: "SELL",
    price: "12",
    quantity: "1",
  })
})

test("does not submit duplicate paired orders when the same canonical fill is delivered concurrently", async () => {
  const context = createContext()
  const ownedOrder = {
    id: "buy-concurrent-fill",
    side: "BUY",
    price: "11",
  }
  context.levelsInfo.get("11").orders.push(ownedOrder)
  let releaseSubmission
  const submissionGate = new Promise((resolve) => {
    releaseSubmission = resolve
  })
  const submitted = []
  const manager = createGridFillManager({
    context,
    placeOrder: async (order) => {
      submitted.push(order)
      await submissionGate
      return { id: "sell-concurrent-fill" }
    },
  })
  const executedOrder = {
    symbol: "TESTUSDT",
    status: "FILLED",
    side: "BUY",
    orderId: ownedOrder.id,
    executedQuantity: { amount: "1" },
  }
  const fill = {
    id: "same-canonical-fill",
    market: { baseAsset: { id: "BASE" } },
    quantity: { amount: "1" },
      quoteQuantity: { amount: "11" },
    commissions: [],
    commissionStatus: "COMPLETE",
  }

  const firstObservation = manager.observeOrder({
    executedOrder,
    fill,
  })
  const secondObservation = manager.observeOrder({
    executedOrder,
    fill,
  })
  await Promise.resolve()
  const submissionsWhileFirstWasPending = submitted.length
  releaseSubmission()
  const [firstResult, secondResult] = await Promise.all([
    firstObservation,
    secondObservation,
  ])

  assert.equal(submissionsWhileFirstWasPending, 1,
    "A duplicate canonical fill must not submit a second paired order while the first acknowledgement is pending.")
  assert.equal(firstResult.matched, true,
    "The first owned fill must complete after its paired order is acknowledged.")
  assert.equal(secondResult.deferred, true,
    "A concurrent duplicate fill must be deferred behind the in-flight paired-order submission.")
  assert.deepEqual(context.levelsInfo.get("11").orders, [],
    "The filled source order must be retired only after one paired replacement is acknowledged.")
})



test("defers Grid replacement when canonical commission status is missing", async () => {
  const context = createContext()
  const ownedOrder = {
    id: "buy-unknown-commission-status",
    side: "BUY",
    price: "11",
  }
  context.levelsInfo.get("11").orders.push(ownedOrder)
  const submitted = []
  const manager = createGridFillManager({
    context,
    placeOrder: async (order) => {
      submitted.push(order)
      return { id: "must-not-submit-before-commission-proof" }
    },
  })

  const result = await manager.observeOrder({
    executedOrder: {
      symbol: "TESTUSDT",
      status: "FILLED",
      side: "BUY",
      orderId: ownedOrder.id,
      executedQuantity: { amount: "1" },
    },
    fill: {
      id: "fill-missing-commission-status",
      market: {
        baseAsset: { id: "BASE" },
        quoteAsset: { id: "QUOTE" },
      },
      price: { amount: "11" },
      quantity: { amount: "1" },
      quoteQuantity: { amount: "11" },
      commissions: [],
    },
  })

  assert.equal(result.deferred, true)
  assert.equal(result.reason, "fill-commission-reconciliation")
  assert.equal(submitted.length, 0)
})

test("includes actual quote-asset BUY commission when calculating the paired SELL", async () => {
  const context = createContext()
  context.levelsInfo.get("11").sellPrice = "11.005"
  context.levelsInfo.get("11").orders.push({
    id: "buy-quote-commission",
    side: "BUY",
    price: "11",
  })
  const submitted = []
  const manager = createGridFillManager({
    context,
    placeOrder: async (order) => {
      submitted.push(order)
      return { id: "sell-after-quote-commission" }
    },
  })

  await manager.observeOrder({
    executedOrder: {
      symbol: "TESTUSDT",
      status: "FILLED",
      side: "BUY",
      orderId: "buy-quote-commission",
      executedQuantity: { amount: "2" },
    },
    fill: {
      id: "fill-with-quote-commission",
      market: {
        baseAsset: { id: "BASE" },
        quoteAsset: { id: "QUOTE" },
      },
      quantity: { amount: "2" },
      quoteQuantity: { amount: "22" },
      commissions: [{
        amount: {
          asset: { id: "QUOTE" },
          amount: "0.02",
        },
      }],
      commissionStatus: "COMPLETE",
    },
  })

  assert.deepEqual(submitted, [{
    side: "SELL",
    price: "11.0101",
    quantity: "2",
  }], "actual quote commission must be included in BUY cost before the replacement SELL is priced")
})



test("prices Grid replacement SELL from actual fill quote notional when execution slips", async () => {
  const context = createContext()
  context.settings.fees = {
    makerRate: "0.001",
    takerRate: "0.001",
    reservedRate: "0.001",
  }
  context.levelsInfo.get("11").sellPrice = "11.01"
  context.levelsInfo.get("11").orders.push({
    id: "buy-slipped-fill",
    side: "BUY",
    price: "11",
  })
  const submitted = []
  const manager = createGridFillManager({
    context,
    placeOrder: async (order) => {
      submitted.push(order)
      return { id: "sell-after-slipped-fill" }
    },
  })

  await manager.observeOrder({
    executedOrder: {
      symbol: "TESTUSDT",
      status: "FILLED",
      side: "BUY",
      orderId: "buy-slipped-fill",
      executedQuantity: { amount: "2" },
    },
    fill: {
      id: "fill-with-slippage",
      market: {
        baseAsset: { id: "BASE" },
        quoteAsset: { id: "QUOTE" },
      },
      price: { amount: "11.1" },
      quantity: { amount: "2" },
      quoteQuantity: { amount: "22.2" },
      commissions: [],
      commissionStatus: "COMPLETE",
    },
  })

  assert.deepEqual(submitted, [{
    side: "SELL",
    price: "11.1782",
    quantity: "1.99",
  }], "the replacement SELL must cover the actual 22.2 USDT fill cost, both possible SELL fee assets, and the configured reserve")
})

test("fails closed when a Grid fill commission is charged in an unpriced third asset", async () => {
  const context = createContext()
  const ownedOrder = {
    id: "buy-third-asset-fee",
    side: "BUY",
    price: "11",
  }
  context.levelsInfo.get("11").orders.push(ownedOrder)
  const manager = createGridFillManager({
    context,
    placeOrder: async () => {
      throw new Error("A replacement must not be submitted with unpriced commission evidence")
    },
  })

  await assert.rejects(manager.observeOrder({
    executedOrder: {
      symbol: "TESTUSDT",
      status: "FILLED",
      side: "BUY",
      orderId: ownedOrder.id,
      executedQuantity: { amount: "1" },
    },
    fill: {
      id: "fill-third-asset-fee",
      market: {
        baseAsset: { id: "BASE" },
        quoteAsset: { id: "QUOTE" },
      },
      quantity: { amount: "1" },
      quoteQuantity: { amount: "11" },
      commissions: [{
        amount: {
          asset: { id: "BNB" },
          amount: "0.00001",
        },
      }],
      commissionStatus: "COMPLETE",
    },
  }), (error) => error instanceof GridCalculationError
    && error.code === GRID_CALCULATION_ERROR_CODES.INVALID_ORDER_COMMISSION)

  assert.equal(context.levelsInfo.get("11").orders[0], ownedOrder,
    "the source fill must remain owned while its commission cannot be valued")
})

async function assertInvalidGridFillEvidence(fill) {
  const context = createContext()
  const ownedOrder = {
    id: `buy-${fill.id}`,
    side: "BUY",
    price: "11",
  }
  context.levelsInfo.get("11").orders.push(ownedOrder)
  const manager = createGridFillManager({
    context,
    placeOrder: async () => {
      throw new Error("A replacement must not be submitted with invalid fill accounting evidence")
    },
  })

  await assert.rejects(
    manager.observeOrder({
      executedOrder: {
        symbol: "TESTUSDT",
        status: "FILLED",
        side: "BUY",
        orderId: ownedOrder.id,
        executedQuantity: { amount: "1" },
      },
      fill,
    }),
    (error) => error instanceof GridCalculationError
      && (error.code === GRID_CALCULATION_ERROR_CODES.INVALID_ORDER_COMMISSION ||
        error.code === GRID_CALCULATION_ERROR_CODES.INVALID_ORDER_QUANTITY),
  )
  assert.equal(context.levelsInfo.get("11").orders[0], ownedOrder,
    "The source order must remain owned when fill accounting evidence is invalid.")
}

test("rejects negative Grid commissions and invalid canonical quote notionals", async () => {
  const invalidFills = [
    {
      id: "fill-negative-commission",
      market: {
        baseAsset: { id: "BASE" },
      },
      quantity: { amount: "1" },
      quoteQuantity: { amount: "11" },
      commissions: [{
        amount: {
          asset: { id: "BASE" },
          amount: "-0.001",
        },
      }],
      commissionStatus: "COMPLETE",
    },
    {
      id: "fill-invalid-quote-notional",
      market: {
        baseAsset: { id: "BASE" },
      },
      quantity: { amount: "1" },
      quoteQuantity: { amount: "not-a-number" },
      commissions: [],
      commissionStatus: "COMPLETE",
    },
    {
      id: "fill-zero-quote-notional",
      market: {
        baseAsset: { id: "BASE" },
      },
      quantity: { amount: "1" },
      quoteQuantity: { amount: "0" },
      commissions: [],
      commissionStatus: "COMPLETE",
    },
  ]

  for (const fill of invalidFills) {
    await assertInvalidGridFillEvidence(fill)
  }
})

test("retains a filled Grid order when SELL commissions exceed gross proceeds", async () => {
  const context = createContext()
  const ownedOrder = {
    id: "sell-invalid-net-proceeds",
    side: "SELL",
    price: "12",
  }
  context.levelsInfo.get("12").orders.push(ownedOrder)
  let replacementCount = 0
  const manager = createGridFillManager({
    context,
    placeOrder: async () => {
      replacementCount += 1
      return { id: "unexpected-replacement" }
    },
  })

  await assert.rejects(
    manager.observeOrder({
      executedOrder: {
        symbol: "TESTUSDT",
        status: "FILLED",
        side: "SELL",
        orderId: ownedOrder.id,
        executedQuantity: { amount: "1" },
      },
      fill: {
        id: "fill-sell-invalid-net-proceeds",
        market: {
          baseAsset: { id: "BASE" },
          quoteAsset: { id: "QUOTE" },
        },
        quantity: { amount: "1" },
        quoteQuantity: { amount: "12" },
        commissions: [{
          amount: {
            asset: { id: "QUOTE" },
            amount: "12.01",
          },
        }],
        commissionStatus: "COMPLETE",
      },
    }),
    (error) => error instanceof GridCalculationError
      && error.code === GRID_CALCULATION_ERROR_CODES.INVALID_ORDER_COMMISSION,
  )
  assert.equal(replacementCount, 0)
  assert.equal(context.levelsInfo.get("12").orders[0], ownedOrder,
    "An invalid terminal fill must not clear the source order or submit its replacement.")
})

test("rejects a malformed canonical commission collection with a typed Grid error", async () => {
  const context = createContext()
  const ownedOrder = {
    id: "buy-invalid-commission-collection",
    side: "BUY",
    price: "11",
  }
  context.levelsInfo.get("11").orders.push(ownedOrder)
  const manager = createGridFillManager({
    context,
    placeOrder: async () => {
      throw new Error("A replacement must not be submitted with malformed commission evidence")
    },
  })

  await assert.rejects(
    manager.observeOrder({
      executedOrder: {
        symbol: "TESTUSDT",
        status: "FILLED",
        side: "BUY",
        orderId: ownedOrder.id,
        executedQuantity: { amount: "1" },
      },
      fill: {
        id: "fill-invalid-commission-collection",
        market: { baseAsset: { id: "BASE" } },
        quantity: { amount: "1" },
        quoteQuantity: { amount: "11" },
        commissions: { amount: "0.001" },
        commissionStatus: "COMPLETE",
      },
    }),
    (error) => error instanceof GridCalculationError
      && error.code === GRID_CALCULATION_ERROR_CODES.INVALID_ORDER_COMMISSION,
  )
  assert.equal(context.levelsInfo.get("11").orders[0], ownedOrder,
    "The source order must remain owned when commission evidence is malformed.")
})

test("rejects malformed base-asset commission evidence with a typed Grid error", async () => {
  const context = createContext()
  const ownedOrder = {
    id: "buy-invalid-commission",
    side: "BUY",
    price: "11",
  }
  context.levelsInfo.get("11").orders.push(ownedOrder)
  const manager = createGridFillManager({
    context,
    placeOrder: async () => undefined,
  })

  await assert.rejects(manager.observeOrder({
    executedOrder: {
      symbol: "TESTUSDT",
      status: "FILLED",
      side: "BUY",
      orderId: ownedOrder.id,
      executedQuantity: { amount: "1" },
    },
    fill: {
      id: "fill-invalid-commission",
      market: { baseAsset: { id: "BASE" } },
      quantity: { amount: "1" },
      quoteQuantity: { amount: "11" },
      commissions: [{
        amount: {
          asset: { id: "BASE" },
          amount: "not-a-number",
        },
      }],
      commissionStatus: "COMPLETE",
    },
  }), (error) => error instanceof GridCalculationError
    && error.code === GRID_CALCULATION_ERROR_CODES.INVALID_ORDER_COMMISSION)
})

test("rejects malformed canonical fill quantity with a typed Grid error", async () => {
  const context = createContext()
  const ownedOrder = {
    id: "buy-invalid-quantity",
    side: "BUY",
    price: "11",
  }
  context.levelsInfo.get("11").orders.push(ownedOrder)
  const manager = createGridFillManager({
    context,
    placeOrder: async () => undefined,
  })

  await assert.rejects(manager.observeOrder({
    executedOrder: {
      symbol: "TESTUSDT",
      status: "FILLED",
      side: "BUY",
      orderId: ownedOrder.id,
      executedQuantity: { amount: "1" },
    },
    fill: {
      id: "fill-invalid-quantity",
      market: { baseAsset: { id: "BASE" } },
      quantity: { amount: "not-a-number" },
      commissions: [],
      commissionStatus: "COMPLETE",
    },
  }), (error) => error instanceof GridCalculationError
    && error.code === GRID_CALCULATION_ERROR_CODES.INVALID_ORDER_QUANTITY)
})


test("does not retry a filled-order replacement while another Grid submission is unresolved", async () => {
  const context = createContext()
  context.submissionUnresolved = true
  const ownedOrder = {
    id: "buy-unknown-replacement",
    side: "BUY",
    price: "11",
  }
  context.levelsInfo.get("11").orders.push(ownedOrder)
  const submissions = []
  const manager = createGridFillManager({
    context,
    placeOrder: async (order) => {
      submissions.push(order)
      return { id: "must-not-submit" }
    },
  })

  const result = await manager.observeOrder({
    executedOrder: {
      symbol: "TESTUSDT",
      status: "FILLED",
      side: "BUY",
      orderId: ownedOrder.id,
      executedQuantity: { amount: "1" },
    },
    fill: {
      id: "fill-unknown-replacement",
      market: { baseAsset: { id: "BASE" } },
      quantity: { amount: "1" },
      quoteQuantity: { amount: "11" },
      commissions: [],
      commissionStatus: "COMPLETE",
    },
  })

  assert.equal(result.deferred, true)
  assert.equal(result.unknown, true)
  assert.equal(result.reasonCode, "GRID_SUBMISSION_OUTCOME_UNKNOWN")
  assert.deepEqual(submissions, [])
  assert.equal(context.levelsInfo.get("11").orders[0], ownedOrder)
})
