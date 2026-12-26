import assert from "node:assert/strict"
import test from "node:test"

import { flushJournal } from "./journal-flush.js"
import { drainUserData } from "./user-data-drain.js"

test("reports an unconfirmed user-data drain", async () => {
  const blockers = await drainUserData({
    drainUserDataEvents: async () => ({
      ok: false,
      errors: [],
    }),
    stageDiagnostics: new Map(),
  })
  assert.deepEqual(blockers, ["USER_DATA_DRAIN:UNCONFIRMED"])
})

test("preserves structured user-data drain failures", async () => {
  const failure = Object.assign(
    new Error("drain failed"),
    { code: "STREAM_UNAVAILABLE" },
  )
  const blockers = await drainUserData({
    drainUserDataEvents: async () => ({
      ok: false,
      errors: [failure],
    }),
    stageDiagnostics: new Map(),
  })
  assert.deepEqual(blockers, ["USER_DATA_DRAIN:STREAM_UNAVAILABLE"])
})

test("converts thrown user-data drain failures into blockers", async () => {
  const blockers = await drainUserData({
    drainUserDataEvents: async () => {
      throw new Error("drain threw")
    },
    stageDiagnostics: new Map(),
  })
  assert.deepEqual(blockers, ["USER_DATA_DRAIN:drain threw"])
})

test("propagates an aborted user-data drain", async () => {
  const controller = new AbortController()
  controller.abort(new Error("shutdown aborted"))
  await assert.rejects(
    drainUserData({
      drainUserDataEvents: async () => ({ ok: true }),
      signal: controller.signal,
      stageDiagnostics: new Map(),
    }),
    /shutdown aborted/,
  )
})

test("reports a missing journal flush capability", async () => {
  const result = await flushJournal({
    eventPublisher: {},
    stageDiagnostics: new Map(),
  })
  assert.equal(result.durable, false)
  assert.deepEqual(result.blockers, ["JOURNAL_FLUSH_UNAVAILABLE"])
})

test("accepts a durable journal flush", async () => {
  const result = await flushJournal({
    eventPublisher: {
      flush: async () => ({
        ok: true,
        durable: true,
      }),
    },
    stageDiagnostics: new Map(),
  })
  assert.equal(result.durable, true)
  assert.deepEqual(result.blockers, [])
})

test("reports a non-durable journal flush without errors", async () => {
  const result = await flushJournal({
    eventPublisher: {
      flush: async () => ({
        ok: false,
        durable: false,
        errors: [],
      }),
    },
    stageDiagnostics: new Map(),
  })
  assert.equal(result.durable, false)
  assert.deepEqual(result.blockers, ["JOURNAL_NOT_DURABLE"])
})

test("preserves structured journal flush failures", async () => {
  const failure = Object.assign(
    new Error("flush failed"),
    { code: "JOURNAL_IO_FAILURE" },
  )
  const result = await flushJournal({
    eventPublisher: {
      flush: async () => ({
        ok: false,
        durable: false,
        errors: [failure],
      }),
    },
    stageDiagnostics: new Map(),
  })
  assert.deepEqual(result.blockers, ["JOURNAL_FLUSH:JOURNAL_IO_FAILURE"])
})

test("converts thrown journal flush failures into blockers", async () => {
  const result = await flushJournal({
    eventPublisher: {
      flush: async () => {
        throw new Error("flush threw")
      },
    },
    stageDiagnostics: new Map(),
  })
  assert.deepEqual(result.blockers, ["JOURNAL_FLUSH:flush threw"])
})

test("propagates an aborted journal flush", async () => {
  const controller = new AbortController()
  controller.abort(new Error("flush aborted"))
  await assert.rejects(
    flushJournal({
      eventPublisher: {
        flush: async () => ({
          ok: true,
          durable: true,
        }),
      },
      signal: controller.signal,
      stageDiagnostics: new Map(),
    }),
    /flush aborted/,
  )
})
