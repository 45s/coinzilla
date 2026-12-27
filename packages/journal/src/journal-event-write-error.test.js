import test from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

import { Journal } from "./journal.js"
import { JournalEventSerializationError, JOURNAL_EVENT_WRITE_ERROR_CODES } from "./journal-event-write-error.js"

test("reports a typed Journal serialization failure with event identity and original cause", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "coinzilla-journal-write-error-"))
  const logs = []
  let handler
  const eventBus = {
    subscribeAll: ({ handler: subscriber }) => {
      handler = subscriber
      return { ok: true,
subscription: { unsubscribe() {} } }
    },
    flush: async () => ({ ok: true }),
  }
  const journal = new Journal({
    eventBus,
    directory,
    logger: { error: (entry) => logs.push(entry) },
  })

  try {
    const started = await journal.start()
    assert.equal(started.ok, true)

    await handler({
      id: "event-123",
      name: "order.cancel_requested",
      source: "harvester",
      data: { strategyId: undefined },
    })
    await handler({
      id: "event-456",
      name: "strategy.paused",
      source: "harvester",
      data: { symbol: "ADAUSDT",
reason: "SHUTDOWN_BUY_CANCEL_INTENT_NOT_DURABLE" },
    })

    const flushed = await journal.flushWrites()
    assert.equal(flushed.ok, false)
    assert.equal(flushed.errors[0] instanceof JournalEventSerializationError, true)
    assert.equal(flushed.errors[0].name, "JournalEventSerializationError")
    assert.equal(flushed.errors[0].code, JOURNAL_EVENT_WRITE_ERROR_CODES.SERIALIZATION_FAILED)
    assert.equal(flushed.errors[0].cause instanceof TypeError, true)
    assert.match(flushed.errors[0].cause.message, /data.*strategyId/)
    assert.deepEqual(flushed.errors[0].context, {
      eventId: "event-123",
      eventName: "order.cancel_requested",
      phase: "SERIALIZE",
    })

    const failureLog = logs.find((entry) => entry.operation === "append-event")
    assert.ok(failureLog, "The write failure must be emitted as a structured Journal log.")
    assert.equal(typeof failureLog, "object")
    assert.equal(failureLog.component, "Journal")
    assert.equal(failureLog.eventName, "order.cancel_requested")
    assert.equal(failureLog.eventId, "event-123")
    assert.equal(failureLog.reasonCode, JOURNAL_EVENT_WRITE_ERROR_CODES.SERIALIZATION_FAILED)
    assert.equal(failureLog.error, flushed.errors[0])
    assert.equal(failureLog.errors[0], flushed.errors[0])
    assert.equal(
      logs.filter((entry) => entry.operation === "append-event").length,
      1,
      "A poisoned Journal session must report its original write failure once, not spam one error per rejected event.",
    )
  } finally {
    await journal.close()
    await rm(directory, { recursive: true,
force: true })
  }
})
