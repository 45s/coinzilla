import assert from "node:assert/strict"
import nodeTest from "node:test"
import { HARVESTER_EVENT_NAMES } from "../../../application/events/event-names.js"
import { createDurableIntentPublisher } from "./create-conservative-durable-lifecycle-publishers.js"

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
