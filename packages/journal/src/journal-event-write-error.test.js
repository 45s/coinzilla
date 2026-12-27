import test from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

import { Journal } from "./journal.js"
import { JOURNAL_STORE } from "./journal-store-injection.js"
import {
  JournalEventAppendError,
  JournalEventSerializationError,
  JournalSessionSyncError,
  JournalOperationStateError,
  JOURNAL_EVENT_WRITE_ERROR_CODES,
} from "./journal-event-write-error.js"

async function createJournalHarness({ store } = {}) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "coinzilla-journal-error-"))
  const logs = []
  let publish
  const eventBus = {
    subscribeAll: ({ handler }) => {
      publish = handler
      return {
        ok: true,
        subscription: {
          unsubscribe() {},
        },
      }
    },
    flush: async () => ({ ok: true }),
  }
  const journal = new Journal({
    eventBus,
    directory,
    logger: {
      error: (entry) => logs.push(entry),
    },
    [JOURNAL_STORE]: store,
  })
  const started = await journal.start()
  assert.equal(started.ok, true)
  return {
    directory,
    logs,
    journal,
    publish,
    cleanup: async () => {
      await journal.close()
      await rm(directory, {
        recursive: true,
        force: true,
      })
    },
  }
}

function assertJournalFailureLog({ logs, error, eventId, eventName, code }) {
  const failureLog = logs.find((entry) => entry.operation === "append-event")
  assert.ok(failureLog, "The write failure must be emitted as a structured Journal log.")
  assert.equal(failureLog.component, "Journal")
  assert.equal(failureLog.eventName, eventName)
  assert.equal(failureLog.eventId, eventId)
  assert.equal(failureLog.code, code)
  assert.equal(Object.hasOwn(error, "reasonCode"), false, "A storage failure code must not be misrepresented as a workflow decision reason.")
  assert.match(error.explanation, /^REASON: /)
  assert.match(failureLog.reason, /^REASON: /)
  assert.equal(failureLog.error, error)
  assert.equal(failureLog.errors[0], error)
  assert.equal(logs.filter((entry) => entry.operation === "append-event").length, 1)
}

test("reports a typed Journal serialization failure with event identity and original cause", async () => {
  const harness = await createJournalHarness()
  try {
    await harness.publish({
      id: "event-123",
      name: "order.cancel_requested",
      source: "harvester",
      data: { strategyId: undefined },
    })
    await harness.publish({
      id: "event-456",
      name: "strategy.paused",
      source: "harvester",
      data: {
        symbol: "ADAUSDT",
        reason: "SHUTDOWN_BUY_CANCEL_INTENT_NOT_DURABLE",
      },
    })

    const flushed = await harness.journal.flushWrites()
    const [error] = flushed.errors
    assert.equal(flushed.ok, false)
    assert.equal(error instanceof JournalEventSerializationError, true)
    assert.equal(error.name, "JournalEventSerializationError")
    assert.equal(error.code, JOURNAL_EVENT_WRITE_ERROR_CODES.SERIALIZATION_FAILED)
    assert.equal(error.cause instanceof TypeError, true)
    assert.match(error.cause.message, /data.*strategyId/)
    assert.deepEqual(error.context, {
      component: "Journal",
      operation: "serialize-event",
      eventId: "event-123",
      eventName: "order.cancel_requested",
      phase: "SERIALIZE",
    })
    assertJournalFailureLog({
      logs: harness.logs,
      error,
      eventId: "event-123",
      eventName: "order.cancel_requested",
      code: JOURNAL_EVENT_WRITE_ERROR_CODES.SERIALIZATION_FAILED,
    })
  } finally {
    await harness.cleanup()
  }
})

test("wraps an append failure with a typed error and preserves the store cause through flushWrites", async () => {
  const cause = new Error("disk write failed")
  const store = {
    ensureDirectory: async () => {},
    acquireWriter: async () => {},
    createSession: async () => ({
      filePath: "test-session.jsonl",
    }),
    append: async () => {
      throw cause
    },
    sync: async () => {},
    closeSession: async () => {},
    releaseWriter: async () => {},
  }
  const harness = await createJournalHarness({ store })
  try {
    await harness.publish({
      id: "event-append-1",
      name: "order.cancel_requested",
      source: "harvester",
      data: {
        symbol: "ADAUSDT",
        reason: "PROCESS_SHUTDOWN",
      },
    })

    const flushed = await harness.journal.flushWrites()
    const [error] = flushed.errors
    assert.equal(flushed.ok, false)
    assert.equal(error instanceof JournalEventAppendError, true)
    assert.equal(error.name, "JournalEventAppendError")
    assert.equal(error.code, JOURNAL_EVENT_WRITE_ERROR_CODES.APPEND_FAILED)
    assert.equal(error.cause, cause)
    assert.deepEqual(error.context, {
      component: "Journal",
      operation: "append-event",
      eventId: "event-append-1",
      eventName: "order.cancel_requested",
      phase: "APPEND",
    })
    assertJournalFailureLog({
      logs: harness.logs,
      error,
      eventId: "event-append-1",
      eventName: "order.cancel_requested",
      code: JOURNAL_EVENT_WRITE_ERROR_CODES.APPEND_FAILED,
    })
  } finally {
    await harness.cleanup()
  }
})


test("wraps session sync failures with an operation-specific error and reports the root cause once", async () => {
  const cause = new Error("fsync returned EIO")
  const store = {
    ensureDirectory: async () => {},
    acquireWriter: async () => {},
    createSession: async () => ({ filePath: "test-session.jsonl" }),
    append: async () => {},
    sync: async () => { throw cause },
    closeSession: async () => {},
    releaseWriter: async () => {},
  }
  const harness = await createJournalHarness({ store })
  try {
    const flushed = await harness.journal.flushWrites()
    assert.equal(flushed.ok, false)
    const [flushError] = flushed.errors
    assert.equal(flushError instanceof JournalSessionSyncError, true)
    assert.equal(flushError.name, "JournalSessionSyncError")
    assert.equal(flushError.code, "JOURNAL_SESSION_SYNC_FAILED")
    assert.equal(flushError.cause, cause)
    assert.equal(flushError.context.component, "Journal")
    assert.equal(flushError.context.operation, "sync-session")
    assert.equal(flushError.context.phase, "SYNC")
    assert.equal(flushError.context.trigger, "flush-writes")
    assert.match(flushError.explanation, /^REASON: /)

    const closed = await harness.journal.close()
    assert.equal(closed.ok, false)
    assert.equal(closed.errors[0] instanceof JournalSessionSyncError, true)
    assert.equal(closed.errors[0].cause, cause)
    const syncLogs = harness.logs.filter((entry) => entry.operation === "sync-session")
    assert.equal(syncLogs.length, 1, "The same underlying sync failure must not be logged repeatedly during close.")
    assert.equal(syncLogs[0].code, "JOURNAL_SESSION_SYNC_FAILED")
    assert.equal(syncLogs[0].reason, flushError.explanation)
    assert.equal(syncLogs[0].error, flushError)
    assert.equal(syncLogs[0].cause, cause)
  } finally {
    await harness.cleanup()
  }
})


test("returns a Journal-owned state error when a read is attempted during an active session", async () => {
  const harness = await createJournalHarness()
  try {
    const result = await harness.journal.read()
    assert.equal(result.ok, false)
    const [error] = result.errors
    assert.equal(error instanceof JournalOperationStateError, true)
    assert.equal(error.name, "JournalOperationStateError")
    assert.equal(error.code, "JOURNAL_READ_REQUIRES_STOPPED_STATE")
    assert.equal(error.context.component, "Journal")
    assert.equal(error.context.operation, "read")
    assert.match(error.explanation, /^REASON: /)
  } finally {
    await harness.cleanup()
  }
})
