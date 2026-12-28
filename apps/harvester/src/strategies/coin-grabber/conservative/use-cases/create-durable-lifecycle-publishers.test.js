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
  assert.equal(result.errors[0].name, "ConservativeDurableIntentPublicationError", "Pending durable intent must return the Conservative-owned custom error.")
  assert.equal(result.errors[0].code, "HARVESTER_CONSERVATIVE_DURABLE_INTENT_ASYNC_PUBLICATION_NOT_ALLOWED", "Pending durable intent must expose its stable failure code.")
  assert.equal(flushCalls, 0, "Pending publication must never be reported as durably flushed.")
})

nodeTest("consumes rejected asynchronous publication observers after failing closed", async () => {
  const publishDurableIntent = createDurableIntentPublisher({
    eventPublisher: {
      publish: () => Promise.reject(new Error("asynchronous observer rejected")),
      flushWrites: async () => ({
        ok: true,
        durable: true,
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
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(result.ok, false)
  assert.equal(
    result.errors[0].code,
    "HARVESTER_CONSERVATIVE_DURABLE_INTENT_ASYNC_PUBLICATION_NOT_ALLOWED",
  )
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
  assert.equal(result.errors[0].name, "ConservativeDurableIntentPublicationError", "Missing Journal flush capability must return the owning custom error.")
  assert.equal(result.errors[0].code, "HARVESTER_CONSERVATIVE_DURABLE_INTENT_JOURNAL_FLUSH_UNAVAILABLE", "Missing Journal flush capability must expose its stable code.")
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
  assert.equal(result.errors[0].name, "ConservativeDurableIntentPublicationError", "A failed Journal flush must be wrapped in the owning custom error.")
  assert.equal(result.errors[0].code, "HARVESTER_CONSERVATIVE_DURABLE_INTENT_JOURNAL_FLUSH_FAILED", "A failed Journal flush must expose its stable failure code.")
  assert.equal(result.errors[0].cause, flushError, "The custom error must preserve the original Journal flush failure as its cause.")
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
        realizedNetProfit: "0",
        pause: true,
        reason: "RECOVERY_SELL_FAILED_MIN_PROFIT",
      },
    },
  })

  assert.equal(continueResult.ok, true, "Residual inventory with recovered basis must publish a valid continuation event.")
  assert.equal(blockedResult.ok, true, "A paused failed-profit recovery cycle must publish a valid blocked event.")
  assert.equal(events.length, 2, "Both the continuation and blocked outcomes must be published.")
  assert.equal(events[0].name, HARVESTER_EVENT_NAMES.RECOVERY_CYCLE_NOT_COMPLETED, "The first event must use the recovery-cycle non-completion contract.")
  assert.equal(events[0].data.outcome, "CONTINUE_SELL_THROUGH", "Residual inventory must be classified as continued sell-through.")
  assert.equal(events[1].data.outcome, "BLOCKED", "A paused failed-profit outcome must be classified as blocked.")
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
  assert.equal(result.errors[0].name, "ConservativeDurableIntentPublicationError", "A rejected lifecycle publication must use the owning custom error.")
  assert.equal(result.errors[0].code, "HARVESTER_CONSERVATIVE_DURABLE_INTENT_EVENT_PUBLICATION_FAILED", "A rejected lifecycle publication must expose its stable failure code.")
  assert.equal(result.errors[0].cause, publicationError, "The custom error must preserve the original publication failure as its cause.")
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
  assert.equal(result.errors[0].name, "ConservativeDurableIntentPublicationError", "A failed durable flush result must use the owning custom error.")
  assert.equal(result.errors[0].code, "HARVESTER_CONSERVATIVE_DURABLE_INTENT_JOURNAL_FLUSH_FAILED", "A failed durable flush result must expose its stable code.")
  assert.equal(result.errors[0].cause, flushError, "A failed durable flush result must preserve its original cause.")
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
  assert.equal(result.errors[0].name, "ConservativeDurableIntentPublicationError", "A missing durable acknowledgement must use the owning custom error.")
  assert.equal(result.errors[0].code, "HARVESTER_CONSERVATIVE_DURABLE_INTENT_JOURNAL_ACKNOWLEDGEMENT_MISSING", "A missing durable acknowledgement must expose its stable failure code.")
  assert.match(result.errors[0].explanation, /^REASON: /, "A missing durable acknowledgement must explain why the broker operation is blocked.")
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
  assert.equal(result.errors[0].name, "ConservativeDurableIntentPublicationError", "A thrown Journal flush failure must use the owning custom error.")
  assert.equal(result.errors[0].code, "HARVESTER_CONSERVATIVE_DURABLE_INTENT_JOURNAL_FLUSH_FAILED", "A thrown Journal flush failure must expose its stable code.")
  assert.equal(result.errors[0].cause, flushError, "A thrown Journal flush failure must preserve the original cause.")
})

nodeTest("classifies an asynchronous shutdown cancellation intent with a stable reason and order context", async () => {
  const logs = []
  const publishDurableIntent = createDurableIntentPublisher({
    eventPublisher: {
      publish: () => new Promise(() => undefined),
      flushWrites: async () => ({ ok: true,
durable: true }),
    },
    logger: {
      error: (record) => logs.push(record),
    },
  })

  const result = await publishDurableIntent({
    eventName: HARVESTER_EVENT_NAMES.ORDER_CANCELLATION_REQUESTED,
    reasonCode: "SHUTDOWN_BUY_CANCEL_INTENT_NOT_DURABLE",
    dataResult: {
      ok: true,
      data: {
        symbol: "ADAUSDT",
        side: "BUY",
        reason: "PROCESS_SHUTDOWN",
        clientOrderId: "shutdown-buy-1",
        brokerOrderId: "broker-shutdown-buy-1",
        ownership: { strategyId: "coin-grabber" },
      },
    },
  })

  const error = result.errors?.[0]
  assert.equal(result.ok, false, "An asynchronous cancellation-intent observer must not authorize broker cancellation.")
  assert.equal(error?.name, "ConservativeDurableIntentPublicationError", "Durable-intent failures must use the Conservative-owned custom error.")
  assert.equal(error?.code, "HARVESTER_CONSERVATIVE_DURABLE_INTENT_ASYNC_PUBLICATION_NOT_ALLOWED", "Asynchronous intent publication must expose its stable failure code.")
  assert.equal(error?.reasonCode, "SHUTDOWN_BUY_CANCEL_INTENT_NOT_DURABLE", "The shutdown cancellation decision must retain its workflow reason code.")
  assert.equal(error?.context.symbol, "ADAUSDT", "The failure context must identify the affected market.")
  assert.equal(error?.context.clientOrderId, "shutdown-buy-1", "The failure context must identify the affected client order.")
  assert.equal(error?.context.brokerOrderId, "broker-shutdown-buy-1", "The failure context must identify the affected broker order.")
  assert.match(error?.explanation ?? "", /^REASON: /, "The failure must include an operator-readable explanation.")
  assert.equal(logs.length, 1, "The durable-intent owner must emit one actionable structured failure record.")
  assert.equal(logs[0].component, "ConservativeDurableIntentPublisher", "The diagnostic must identify the owning component.")
  assert.equal(logs[0].operation, "publish-durable-intent", "The diagnostic must identify the failed operation.")
  assert.equal(logs[0].reasonCode, "SHUTDOWN_BUY_CANCEL_INTENT_NOT_DURABLE", "The diagnostic must retain the shutdown decision reason.")
  assert.equal(logs[0].error, error, "The structured diagnostic must retain the exact typed failure.")
})

nodeTest("wraps a Journal flush rejection with its original cause and stable operation context", async () => {
  const cause = new Error("Journal append failed")
  const publishDurableIntent = createDurableIntentPublisher({
    eventPublisher: {
      publish: () => ({ ok: true }),
      flushWrites: async () => { throw cause },
    },
  })

  const result = await publishDurableIntent({
    eventName: HARVESTER_EVENT_NAMES.ORDER_CANCELLATION_REQUESTED,
    reasonCode: "SHUTDOWN_BUY_CANCEL_INTENT_NOT_DURABLE",
    dataResult: {
      ok: true,
      data: {
        symbol: "ADAUSDT",
        side: "BUY",
        reason: "PROCESS_SHUTDOWN",
        clientOrderId: "shutdown-buy-2",
      },
    },
  })

  const error = result.errors?.[0]
  assert.equal(result.ok, false, "A rejected Journal durability barrier must fail the cancellation-intent operation.")
  assert.equal(error?.name, "ConservativeDurableIntentPublicationError", "The caller must receive an operation-specific custom error.")
  assert.equal(error?.code, "HARVESTER_CONSERVATIVE_DURABLE_INTENT_JOURNAL_FLUSH_FAILED", "Journal flush rejection must expose its stable failure code.")
  assert.equal(error?.cause, cause, "The custom error must preserve the original Journal failure as its cause.")
  assert.equal(error?.context.eventName, HARVESTER_EVENT_NAMES.ORDER_CANCELLATION_REQUESTED, "The custom error must identify the source lifecycle event.")
  assert.equal(error?.context.symbol, "ADAUSDT", "The custom error must retain the affected market.")
  assert.equal(error?.reasonCode, "SHUTDOWN_BUY_CANCEL_INTENT_NOT_DURABLE", "The custom error must preserve the shutdown decision reason.")
})

nodeTest("classifies a missing Journal durability acknowledgement instead of returning a generic Error", async () => {
  const publishDurableIntent = createDurableIntentPublisher({
    eventPublisher: {
      publish: () => ({ ok: true }),
      flushWrites: async () => ({ ok: true,
durable: false }),
    },
  })

  const result = await publishDurableIntent({
    eventName: HARVESTER_EVENT_NAMES.ORDER_CANCELLATION_REQUESTED,
    reasonCode: "SHUTDOWN_BUY_CANCEL_INTENT_NOT_DURABLE",
    dataResult: {
      ok: true,
      data: {
        symbol: "ADAUSDT",
        side: "BUY",
        reason: "PROCESS_SHUTDOWN",
      },
    },
  })

  assert.equal(result.ok, false, "A flush without durable confirmation must fail closed.")
  assert.equal(result.errors?.[0]?.name, "ConservativeDurableIntentPublicationError", "A missing durability acknowledgement must use the owning custom error.")
  assert.equal(result.errors?.[0]?.code, "HARVESTER_CONSERVATIVE_DURABLE_INTENT_JOURNAL_ACKNOWLEDGEMENT_MISSING", "A missing durability acknowledgement must have its own stable failure code.")
  assert.match(result.errors?.[0]?.explanation ?? "", /^REASON: /, "A missing durability acknowledgement must explain why the broker operation is blocked.")
})

nodeTest("classifies a missing Journal flush capability with an actionable custom error", async () => {
  const publishDurableIntent = createDurableIntentPublisher({
    eventPublisher: {
      publish: () => ({ ok: true }),
    },
  })

  const result = await publishDurableIntent({
    eventName: HARVESTER_EVENT_NAMES.ORDER_CANCELLATION_REQUESTED,
    reasonCode: "SHUTDOWN_BUY_CANCEL_INTENT_NOT_DURABLE",
    dataResult: {
      ok: true,
      data: {
        symbol: "ADAUSDT",
        side: "BUY",
        reason: "PROCESS_SHUTDOWN",
      },
    },
  })

  assert.equal(result.ok, false, "A missing write-only Journal flush capability must block the cancellation.")
  assert.equal(result.errors?.[0]?.name, "ConservativeDurableIntentPublicationError", "A missing Journal capability must use the owning custom error.")
  assert.equal(result.errors?.[0]?.code, "HARVESTER_CONSERVATIVE_DURABLE_INTENT_JOURNAL_FLUSH_UNAVAILABLE", "A missing Journal capability must expose a stable failure code.")
  assert.equal(result.errors?.[0]?.reasonCode, "SHUTDOWN_BUY_CANCEL_INTENT_NOT_DURABLE", "A missing Journal capability must retain the shutdown decision reason.")
})

nodeTest("wraps synchronous lifecycle publisher exceptions with event and order context", async () => {
  const cause = new Error("event bus publish threw")
  let flushCalls = 0
  const logs = []
  const publishDurableIntent = createDurableIntentPublisher({
    eventPublisher: {
      publish: () => { throw cause },
      flushWrites: async () => {
        flushCalls += 1
        return { ok: true,
durable: true }
      },
    },
    logger: { error: (record) => logs.push(record) },
  })

  const result = await publishDurableIntent({
    eventName: HARVESTER_EVENT_NAMES.ORDER_CANCELLATION_REQUESTED,
    reasonCode: "SHUTDOWN_BUY_CANCEL_INTENT_NOT_DURABLE",
    dataResult: {
      ok: true,
      data: {
        symbol: "ADAUSDT",
        side: "BUY",
        clientOrderId: "shutdown-buy-3",
        reason: "PROCESS_SHUTDOWN",
      },
    },
  })

  const error = result.errors?.[0]
  assert.equal(result.ok, false, "A synchronous event publication exception must block the broker mutation.")
  assert.equal(error?.name, "ConservativeDurableIntentPublicationError", "The publisher exception must use the owning custom error.")
  assert.equal(error?.code, "HARVESTER_CONSERVATIVE_DURABLE_INTENT_EVENT_PUBLICATION_FAILED", "The publisher exception must expose its stable failure code.")
  assert.equal(error?.cause, cause, "The publisher exception must be retained as the original cause.")
  assert.equal(error?.context.clientOrderId, "shutdown-buy-3", "The failure context must identify the affected order.")
  assert.equal(flushCalls, 0, "A rejected event publication must not be followed by a Journal flush.")
  assert.equal(logs.length, 1, "The owning boundary must log the publication exception once.")
  assert.equal(logs[0].reasonCode, "SHUTDOWN_BUY_CANCEL_INTENT_NOT_DURABLE", "The structured failure must retain the shutdown decision reason.")
})

nodeTest("rejects an explicitly pending cancellation publication without awaiting it", async () => {
  let flushCalls = 0
  const publishDurableIntent = createDurableIntentPublisher({
    eventPublisher: {
      publish: () => ({ pending: true }),
      flushWrites: async () => {
        flushCalls += 1
        return { ok: true,
durable: true }
      },
    },
  })

  const result = await publishDurableIntent({
    eventName: HARVESTER_EVENT_NAMES.ORDER_CANCELLATION_REQUESTED,
    reasonCode: "SHUTDOWN_BUY_CANCEL_INTENT_NOT_DURABLE",
    dataResult: {
      ok: true,
      data: {
        symbol: "ADAUSDT",
        side: "BUY",
        reason: "PROCESS_SHUTDOWN",
      },
    },
  })

  assert.equal(result.ok, false, "An explicitly pending cancellation publication must fail closed.")
  assert.equal(result.errors?.[0]?.code, "HARVESTER_CONSERVATIVE_DURABLE_INTENT_ASYNC_PUBLICATION_NOT_ALLOWED", "An explicitly pending publication must expose the asynchronous-publication failure code.")
  assert.equal(flushCalls, 0, "An explicitly pending publication must never reach the durability flush.")
})

nodeTest("keeps a failed durable intent result when structured logging throws", async () => {
  const cause = new Error("Journal append failed")
  const publishDurableIntent = createDurableIntentPublisher({
    eventPublisher: {
      publish: () => ({ ok: false,
errors: [cause] }),
      flushWrites: async () => ({ ok: true,
durable: true }),
    },
    logger: {
      error: () => { throw new Error("logger unavailable") },
    },
  })

  const result = await publishDurableIntent({
    eventName: HARVESTER_EVENT_NAMES.ORDER_CANCELLATION_REQUESTED,
    reasonCode: "SHUTDOWN_BUY_CANCEL_INTENT_NOT_DURABLE",
    dataResult: {
      ok: true,
      data: {
        symbol: "ADAUSDT",
        side: "BUY",
        reason: "PROCESS_SHUTDOWN",
      },
    },
  })

  assert.equal(result.ok, false, "A diagnostic logger failure must not change the durable-intent result.")
  assert.equal(result.errors[0].code, "HARVESTER_CONSERVATIVE_DURABLE_INTENT_EVENT_PUBLICATION_FAILED", "The publication failure must retain its stable code.")
  assert.equal(result.errors[0].cause, cause, "The original Journal failure must remain the native cause.")
})



nodeTest("wraps a throwing publisher capability accessor with a typed publication error", async () => {
  const cause = new Error("publisher capability getter failed")
  let flushCalls = 0
  const eventPublisher = {
    get publish() {
      throw cause
    },
    flushWrites: async () => {
      flushCalls += 1
      return { ok: true,
durable: true }
    },
  }
  const publishDurableIntent = createDurableIntentPublisher({
    eventPublisher,
  })

  const result = await publishDurableIntent({
    eventName: HARVESTER_EVENT_NAMES.ORDER_CANCELLATION_REQUESTED,
    reasonCode: "SHUTDOWN_BUY_CANCEL_INTENT_NOT_DURABLE",
    dataResult: {
      ok: true,
      data: {
        symbol: "ADAUSDT",
        side: "BUY",
        clientOrderId: "shutdown-buy-getter",
      },
    },
  })

  assert.equal(result.ok, false, "A throwing publisher capability accessor must fail closed.")
  assert.equal(result.errors[0].name, "ConservativeDurableIntentPublicationError")
  assert.equal(result.errors[0].code, "HARVESTER_CONSERVATIVE_DURABLE_INTENT_EVENT_PUBLICATION_FAILED")
  assert.equal(result.errors[0].cause, cause, "The capability accessor failure must remain the native cause.")
  assert.equal(result.errors[0].context.clientOrderId, "shutdown-buy-getter")
  assert.equal(result.errors[0].reasonCode, "SHUTDOWN_BUY_CANCEL_INTENT_NOT_DURABLE")
  assert.equal(flushCalls, 0, "A failed publication capability must never proceed to Journal flush.")
})
