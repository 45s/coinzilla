import assert from "node:assert/strict"
import nodeTest from "node:test"
import { HARVESTER_EVENT_NAMES } from "../../../../application/events/event-names.js"
import {
  createDurableIntentPublisher,
  createRecoveryCycleNotCompletedPublisher,
} from "./create-durable-lifecycle-publishers.js"

nodeTest("flushes a synchronously published lifecycle intent before returning durable success", async () => {
  const calls = []
  const publishDurableIntent = createDurableIntentPublisher({
    eventPublisher: {
      publish: (event) => calls.push(["publish", event.name]),
      flushWrites: async () => {
        calls.push(["flush"])
        return {
          ok: true,
          durable: true,
        }
      },
    },
  })
  const result = await publishDurableIntent({
    eventName: HARVESTER_EVENT_NAMES.ORDER_CANCEL_REQUESTED,
    dataResult: {
      ok: true,
      data: {
        side: "SELL",
      },
    },
  })
  assert.equal(result.ok, true, "A flushed lifecycle intent must return success.")
  assert.deepEqual(calls, [
    ["publish", HARVESTER_EVENT_NAMES.ORDER_CANCEL_REQUESTED],
    ["flush"],
  ], "The durable flush must follow publication before the caller proceeds.")
})

nodeTest("rejects pending asynchronous recovery intent publication without flushing", async () => {
  let flushCalls = 0
  const publishDurableIntent = createDurableIntentPublisher({
    eventPublisher: {
      publish: () => new Promise(() => undefined),
      flushWrites: async () => {
        flushCalls += 1
        return {
          ok: true,
          durable: true,
        }
      },
    },
  })
  const result = await publishDurableIntent({
    eventName: HARVESTER_EVENT_NAMES.ORDER_CANCEL_REQUESTED,
    dataResult: {
      ok: true,
      data: {
        side: "SELL",
      },
    },
  })
  assert.equal(result.ok, false, "Pending recovery cancellation intent must fail closed.")
  assert.equal(result.errors[0].message, "Durable recovery lifecycle intent publication must complete synchronously before Journal flush")
  assert.equal(flushCalls, 0, "Pending publication must never be reported as durably flushed.")
})

nodeTest("does not await optional asynchronous initial BUY intent publication", async () => {
  let flushCalls = 0
  const publishDurableIntent = createDurableIntentPublisher({
    eventPublisher: {
      publish: () => new Promise(() => undefined),
      flushWrites: async () => {
        flushCalls += 1
        return {
          ok: true,
          durable: true,
        }
      },
    },
  })
  const result = await publishDurableIntent({
    eventName: HARVESTER_EVENT_NAMES.ORDER_SUBMISSION_REQUESTED,
    dataResult: {
      ok: true,
      data: {
        side: "BUY",
      },
    },
  })
  assert.equal(result.ok, true, "Optional asynchronous initial BUY observation must not block the workflow.")
  assert.equal(result.data.skipped, true, "The observer-only publication must be reported as skipped.")
  assert.equal(flushCalls, 0, "A skipped observer publication must not trigger a Journal flush.")
})

nodeTest("fails closed when the durable Journal flush capability is unavailable", async () => {
  const publishDurableIntent = createDurableIntentPublisher({
    eventPublisher: {
      publish: () => ({ ok: true }),
    },
  })

  const result = await publishDurableIntent({
    eventName: HARVESTER_EVENT_NAMES.ORDER_CANCEL_REQUESTED,
    dataResult: {
      ok: true,
      data: {
        side: "SELL",
      },
    },
  })

  assert.equal(result.ok, false)
  assert.match(result.errors[0].message, /durable Journal write-only flush capability/)
})

nodeTest("propagates durable Journal flush failures without claiming intent durability", async () => {
  const flushError = new Error("Journal flush failed")
  const publishDurableIntent = createDurableIntentPublisher({
    eventPublisher: {
      publish: () => ({ ok: true }),
      flushWrites: async () => {
        throw flushError
      },
    },
  })

  const result = await publishDurableIntent({
    eventName: HARVESTER_EVENT_NAMES.ORDER_CANCEL_REQUESTED,
    dataResult: {
      ok: true,
      data: {
        side: "SELL",
      },
    },
  })

  assert.equal(result.ok, false)
  assert.equal(result.errors[0], flushError)
})

nodeTest("omits recovery-cycle facts when completion data or required accounting facts are absent", () => {
  const events = []
  const publishRecoveryCycleNotCompleted = createRecoveryCycleNotCompletedPublisher({
    eventPublisher: {
      publish: (event) => {
        events.push(event)
        return { ok: true }
      },
    },
    pairs: {
      ADAUSDT: {
        keepQuantity: "1",
        minProfit: "0.1",
      },
    },
  })
  const order = {
    clientOrderId: "recovery-sell-1",
    brokerOrderId: "broker-recovery-sell-1",
    market: {
      id: "binance:ADAUSDT",
      symbol: "ADAUSDT",
    },
  }

  assert.equal(publishRecoveryCycleNotCompleted({
    order,
    completion: { ok: true },
  }), undefined)
  assert.equal(publishRecoveryCycleNotCompleted({
    order,
    completion: {
      ok: true,
      data: {
        reason: "RECOVERY_PROFIT_TARGET_NOT_MET_CONTINUE_RECOVERY",
        pause: false,
      },
    },
  }), undefined)
  assert.equal(events.length, 0)
})

nodeTest("publishes complete recovery-cycle facts with continue and blocked outcomes", () => {
  const events = []
  const publishRecoveryCycleNotCompleted = createRecoveryCycleNotCompletedPublisher({
    eventPublisher: {
      publish: (event) => {
        events.push(event)
        return { ok: true }
      },
    },
  })
  const order = {
    clientOrderId: "recovery-sell-1",
    brokerOrderId: "broker-recovery-sell-1",
    market: {
      id: "binance:ADAUSDT",
      symbol: "ADAUSDT",
    },
  }
  const baseData = {
    realizedNetProfit: "1",
    activeQuantity: "10",
    keepQuantity: "1",
    minProfit: "0.1",
  }

  const continueResult = publishRecoveryCycleNotCompleted({
    order,
    completion: {
      ok: true,
      data: {
        ...baseData,
        pause: false,
        reason: "RESIDUAL_INVENTORY_REQUIRES_SELL_THROUGH",
      },
    },
  })
  const blockedResult = publishRecoveryCycleNotCompleted({
    order,
    completion: {
      ok: true,
      data: {
        ...baseData,
        pause: true,
        reason: "RECOVERY_PROFIT_TARGET_NOT_MET_CONTINUE_RECOVERY",
      },
    },
  })

  assert.equal(continueResult.ok, true)
  assert.equal(blockedResult.ok, true)
  assert.equal(events.length, 2)
  assert.equal(events[0].name, HARVESTER_EVENT_NAMES.RECOVERY_CYCLE_NOT_COMPLETED)
  assert.equal(events[0].data.outcome, "CONTINUE_SELL_THROUGH")
  assert.equal(events[1].data.outcome, "BLOCKED")
})


nodeTest("returns the original lifecycle publication failure without attempting a durable flush", async () => {
  const publicationError = new Error("lifecycle event publication failed")
  let flushCalls = 0
  const publishDurableIntent = createDurableIntentPublisher({
    eventPublisher: {
      publish: () => ({
        ok: false,
        errors: [publicationError],
      }),
      flushWrites: async () => {
        flushCalls += 1
        return {
          ok: true,
          durable: true,
        }
      },
    },
  })

  const result = await publishDurableIntent({
    eventName: HARVESTER_EVENT_NAMES.ORDER_CANCEL_REQUESTED,
    dataResult: {
      ok: true,
      data: {
        side: "SELL",
      },
    },
  })

  assert.equal(result.ok, false, "A rejected lifecycle publication must remain a failed durable-intent result.")
  assert.equal(result.errors[0], publicationError, "The original publication error must be preserved.")
  assert.equal(flushCalls, 0, "A failed publication must never be followed by a durable flush.")
})

nodeTest("returns skipped when no lifecycle publisher is configured", async () => {
  const publishDurableIntent = createDurableIntentPublisher({
    eventPublisher: {},
  })

  const result = await publishDurableIntent({
    eventName: HARVESTER_EVENT_NAMES.ORDER_CANCEL_REQUESTED,
    dataResult: {
      ok: true,
      data: {
        side: "SELL",
      },
    },
  })

  assert.equal(result.ok, true, "An unavailable optional lifecycle observer must not fail the business workflow.")
  assert.equal(result.data.skipped, true, "The missing observer must be represented as an explicit skipped result.")
})

nodeTest("fails closed when a published trading intent has no durable Journal flush capability", async () => {
  const publishDurableIntent = createDurableIntentPublisher({
    eventPublisher: {
      publish: () => undefined,
    },
  })

  const result = await publishDurableIntent({
    eventName: HARVESTER_EVENT_NAMES.ORDER_CANCEL_REQUESTED,
    dataResult: {
      ok: true,
      data: {
        side: "SELL",
      },
    },
  })

  assert.equal(result.ok, false, "A published trading intent without durable flush support must fail closed.")
  assert.match(
    result.errors[0].message,
    /write-only durable Journal flush capability/,
    "The failure must identify the missing write-only durable Journal flush capability.",
  )
})

nodeTest("propagates an explicitly failed durable Journal flush result", async () => {
  const flushError = new Error("durable Journal flush failed")
  const publishDurableIntent = createDurableIntentPublisher({
    eventPublisher: {
      publish: () => undefined,
      flushWrites: async () => ({
        ok: false,
        errors: [flushError],
      }),
    },
  })

  const result = await publishDurableIntent({
    eventName: HARVESTER_EVENT_NAMES.ORDER_CANCEL_REQUESTED,
    dataResult: {
      ok: true,
      data: {
        side: "SELL",
      },
    },
  })

  assert.equal(result.ok, false, "An explicitly failed Journal flush must remain a failed intent result.")
  assert.equal(result.errors[0], flushError, "The original durable flush error must be preserved.")
})

nodeTest("fails closed when the durable Journal flush completes without a durability acknowledgement", async () => {
  const publishDurableIntent = createDurableIntentPublisher({
    eventPublisher: {
      publish: () => undefined,
      flushWrites: async () => ({
        ok: true,
        durable: false,
      }),
    },
  })

  const result = await publishDurableIntent({
    eventName: HARVESTER_EVENT_NAMES.ORDER_CANCEL_REQUESTED,
    dataResult: {
      ok: true,
      data: {
        side: "SELL",
      },
    },
  })

  assert.equal(result.ok, false, "A successful but non-durable flush must not authorize a trading intent.")
  assert.match(
    result.errors[0].message,
    /not durably journaled/,
    "The failure must explain that the intent was not durably journaled.",
  )
})

nodeTest("preserves thrown durable Journal flush failures", async () => {
  const flushError = new Error("Journal flush transport failed")
  const publishDurableIntent = createDurableIntentPublisher({
    eventPublisher: {
      publish: () => undefined,
      flushWrites: async () => {
        throw flushError
      },
    },
  })

  const result = await publishDurableIntent({
    eventName: HARVESTER_EVENT_NAMES.ORDER_CANCEL_REQUESTED,
    dataResult: {
      ok: true,
      data: {
        side: "SELL",
      },
    },
  })

  assert.equal(result.ok, false, "A thrown durable flush failure must be converted into a failed intent result.")
  assert.equal(result.errors[0], flushError, "The thrown flush error must remain the original cause.")
})
