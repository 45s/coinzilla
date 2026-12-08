import assert from "node:assert/strict"
import nodeTest from "node:test"
import {
  Asset,
  CanonicalOrder,
  Fill,
  Market,
  Money,
  Quantity,
} from "@coinzilla/entities"
import { createAcknowledgedFillReconciliationWorkflow } from "./create-acknowledged-fill-reconciliation-workflow.js"

const baseAsset = new Asset({
  id: "doge",
  code: "DOGE",
})
const quoteAsset = new Asset({
  id: "usdt",
  code: "USDT",
})
const market = new Market({
  venue: "binance",
  symbol: "DOGEUSDT",
  baseAsset,
  quoteAsset,
})

function createFilledOrder({ quantity = "1", status = "FILLED" } = {}) {
  const orderQuantity = new Quantity({
    amount: quantity,
    asset: baseAsset,
  })
  const executedQuantity = status === "FILLED"
    ? orderQuantity
    : new Quantity({
      amount: "0",
      asset: baseAsset,
    })
  return new CanonicalOrder({
    clientOrderId: "acknowledged-buy",
    brokerOrderId: "broker-acknowledged-buy",
    market,
    side: "BUY",
    type: "LIMIT_MAKER",
    limitPrice: new Money({
      amount: "99.95",
      asset: quoteAsset,
    }),
    originalQuantity: orderQuantity,
    executedQuantity,
    status,
    createdAt: 1,
    acknowledgedAt: 2,
    updatedAt: 3,
    ...(status === "FILLED" ? { completedAt: 3 } : {}),
  })
}

function getFillQuoteQuantity({ quantity }) {
  if (quantity === "0.4") {
    return "39.98"
  }
  if (quantity === "0.6") {
    return "59.97"
  }
  return "99.95"
}

function createFill({ tradeId, quantity, executedAt, order = createFilledOrder() }) {
  return new Fill({
    tradeId,
    brokerOrderId: order.brokerOrderId,
    market,
    side: order.side,
    price: order.limitPrice,
    quantity: new Quantity({
      amount: quantity,
      asset: baseAsset,
    }),
    quoteQuantity: new Money({
      amount: getFillQuoteQuantity({ quantity }),
      asset: quoteAsset,
    }),
    commissions: [],
    commissionStatus: "COMPLETE",
    executedAt,
  })
}

function createHarness({ fills = [], brokerResult, processResult } = {}) {
  const calls = {
    broker: [],
    events: [],
    pauses: [],
  }
  const broker = {
    getFills: async (input) => {
      calls.broker.push(input)
      return brokerResult ?? {
        ok: true,
        data: fills,
      }
    },
  }
  const workflow = createAcknowledgedFillReconciliationWorkflow({
    broker,
    processUserDataEventTransition: async ({ event }) => {
      calls.events.push(event)
      return processResult ?? {
        ok: true,
      }
    },
    pause: async (input) => {
      calls.pauses.push(input)
    },
  })
  return {
    calls,
    workflow,
  }
}

nodeTest("does not read or apply fills when the acknowledgement is not FILLED", async () => {
  const { calls, workflow } = createHarness()
  const order = createFilledOrder({
    status: "OPEN",
  })

  const result = await workflow({
    order,
  })

  assert.equal(result.ok, true, "A non-FILLED acknowledgement must not enter immediate-fill reconciliation.")
  assert.equal(result.data.reconciled, false, "A non-FILLED acknowledgement must report that no reconciliation was required.")
  assert.equal(calls.broker.length, 0, "A non-FILLED acknowledgement must not trigger a broker fill-history read.")
  assert.equal(calls.events.length, 0, "A non-FILLED acknowledgement must not apply execution events.")
})

nodeTest("applies canonical fills in execution order with cumulative order quantities", async () => {
  const order = createFilledOrder()
  const fills = [
    createFill({
      tradeId: "second-fill",
      quantity: "0.6",
      executedAt: 12,
      order,
    }),
    createFill({
      tradeId: "first-fill",
      quantity: "0.4",
      executedAt: 11,
      order,
    }),
  ]
  const { calls, workflow } = createHarness({
    fills,
  })

  const result = await workflow({
    order,
  })

  assert.equal(result.ok, true, "Complete canonical fill history must reconcile successfully.")
  assert.equal(result.data.fills, 2, "The reconciliation result must count both unique canonical fills.")
  assert.equal(calls.broker.length, 1, "A FILLED acknowledgement must read broker execution history exactly once.")
  assert.deepEqual(calls.events.map(({ fill }) => fill.tradeId), ["first-fill", "second-fill"], "Execution events must be applied in canonical execution-time order.")
  assert.deepEqual(calls.events.map(({ executedOrder }) => executedOrder.executedQuantity.amount), ["0.4", "1"], "Each event must carry the exact cumulative executed quantity.")
  assert.deepEqual(calls.events.map(({ executedOrder }) => executedOrder.status), ["PARTIALLY_FILLED", "FILLED"], "Only the final cumulative execution may produce a FILLED order state.")
})

nodeTest("applies an identical duplicate fill only once", async () => {
  const order = createFilledOrder()
  const fill = createFill({
    tradeId: "duplicate-fill",
    quantity: "1",
    executedAt: 11,
    order,
  })
  const { calls, workflow } = createHarness({
    fills: [fill, fill],
  })

  const result = await workflow({
    order,
  })

  assert.equal(result.ok, true, "Identical duplicate fill records must be deduplicated before accounting.")
  assert.equal(result.data.fills, 1, "The result must count the unique fill identity rather than duplicate notifications.")
  assert.equal(calls.events.length, 1, "A duplicate broker-history record must never be applied twice.")
})

nodeTest("fails closed before applying any fill when duplicate identities contain conflicting facts", async () => {
  const order = createFilledOrder()
  const fills = [
    createFill({
      tradeId: "conflicting-fill",
      quantity: "1",
      executedAt: 11,
      order,
    }),
    createFill({
      tradeId: "conflicting-fill",
      quantity: "0.4",
      executedAt: 11,
      order,
    }),
  ]
  const { calls, workflow } = createHarness({
    fills,
  })

  const result = await workflow({
    order,
  })

  assert.equal(result.ok, false, "Conflicting facts for one fill identity must reject reconciliation.")
  assert.equal(calls.events.length, 0, "No fill may be applied before the complete broker history passes identity and duplicate validation.")
  assert.equal(calls.pauses[0]?.reason, "ACKNOWLEDGED_FILL_HISTORY_CONFLICTING_DUPLICATE", "The affected market must be paused with the specific conflicting-duplicate reason.")
})

nodeTest("pauses when broker execution history does not reconcile to the FILLED quantity", async () => {
  const order = createFilledOrder()
  const fills = [
    createFill({
      tradeId: "incomplete-fill",
      quantity: "0.4",
      executedAt: 11,
      order,
    }),
  ]
  const { calls, workflow } = createHarness({
    fills,
  })

  const result = await workflow({
    order,
  })

  assert.equal(result.ok, false, "Incomplete execution history must not be accepted as a completed order.")
  assert.equal(calls.events.length, 0, "Incomplete history must be rejected before any execution is applied.")
  assert.equal(calls.pauses[0]?.reason, "ACKNOWLEDGED_FILL_HISTORY_INCOMPLETE", "The affected market must be paused with the incomplete-history reason.")
})

nodeTest("pauses when canonical execution history cannot be read", async () => {
  const brokerError = new Error("broker fill history unavailable")
  const { calls, workflow } = createHarness({
    brokerResult: {
      ok: false,
      errors: [brokerError],
    },
  })

  const result = await workflow({
    order: createFilledOrder(),
  })

  assert.equal(result.ok, false, "A failed broker history read must fail the reconciliation workflow.")
  assert.equal(calls.events.length, 0, "A failed broker history read must not apply speculative execution events.")
  assert.equal(calls.pauses[0]?.reason, "ACKNOWLEDGED_BUY_FILL_RECONCILIATION_FAILED", "A failed history read must pause the affected market with its established failure reason.")
  assert.equal(calls.pauses[0]?.error, brokerError, "The pause must retain the original broker history error.")
})

nodeTest("pauses when applying a validated execution event fails", async () => {
  const accountingError = new Error("execution accounting rejected")
  const order = createFilledOrder()
  const fills = [
    createFill({
      tradeId: "apply-failure-fill",
      quantity: "1",
      executedAt: 11,
      order,
    }),
  ]
  const { calls, workflow } = createHarness({
    fills,
    processResult: {
      ok: false,
      errors: [accountingError],
    },
  })

  const result = await workflow({
    order,
  })

  assert.equal(result.ok, false, "A rejected serialized execution transition must fail acknowledgement reconciliation.")
  assert.equal(calls.events.length, 1, "The workflow must attempt the validated canonical execution exactly once.")
  assert.equal(calls.pauses[0]?.reason, "ACKNOWLEDGED_FILL_APPLICATION_FAILED", "A failed execution transition must pause with the established accounting failure reason.")
  assert.equal(calls.pauses[0]?.error, accountingError, "The pause must preserve the original execution transition error.")
})
