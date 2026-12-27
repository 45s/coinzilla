import test from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

import { Journal } from "./journal.js"
import { JournalEventWriteError, JOURNAL_EVENT_WRITE_ERROR_CODES } from "./journal-event-write-error.js"

test("reports a typed Journal serialization failure with event identity and original cause", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "coinzilla-journal-write-error-"))
  const logs = []
  let handler
  const eventBus = {
    subscribeAll: ({ handler: subscriber }) => {
      handler = subscriber
      return { ok: true, subscription: { unsubscribe() {} } }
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

    const flushed = await journal.flushWrites()
    assert.equal(flushed.ok, false)
    assert.equal(flushed.errors[0] instanceof JournalEventWriteError, true)
    assert.equal(flushed.errors[0].name, "JournalEventWriteError")
    assert.equal(flushed.errors[0].code, JOURNAL_EVENT_WRITE_ERROR_CODES.SERIALIZATION_FAILED)
    assert.equal(flushed.errors[0].cause instanceof TypeError, true)
    assert.match(flushed.errors[0].cause.message, /data.*strategyId/)
    assert.deepEqual(flushed.errors[0].context, {
      eventId: "event-123",
      eventName: "order.cancel_requested",
      phase: "SERIALIZE",
    })

    assert.equal(logs.length, 1)
    assert.equal(typeof logs[0], "object")
    assert.equal(logs[0].component, "Journal")
    assert.equal(logs[0].operation, "append-event")
    assert.equal(logs[0].eventName, "order.cancel_requested")
    assert.equal(logs[0].eventId, "event-123")
    assert.equal(logs[0].error, flushed.errors[0])
    assert.equal(logs[0].errors[0], flushed.errors[0])
  } finally {
    await journal.close()
    await rm(directory, { recursive: true, force: true })
  }
})
