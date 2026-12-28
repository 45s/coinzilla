import assert from "node:assert/strict"
import test from "node:test"
import { initializeHarvesterOperationalStateStore } from "./initialize-operational-state-store.js"

test("requires explicit confirmation before acquiring locks or creating a ledger", async () => {
  let lockCalls = 0
  let storeCalls = 0
  const result = await initializeHarvesterOperationalStateStore({
    confirmed: false,
    acquireProcessLock: async () => { lockCalls += 1; return { ok: true,
release: async () => ({ ok: true }) } },
    createStore: () => { storeCalls += 1; return { initialize: async () => ({ ok: true,
data: { durable: true } }) } },
  })
  assert.equal(result.ok, false, "Operational State Store initialization must require an explicit operator confirmation.")
  assert.equal(lockCalls, 0, "Unconfirmed initialization must not acquire process locks.")
  assert.equal(storeCalls, 0, "Unconfirmed initialization must not create a store.")
})

test("initializes operational state only while holding the broker-wide and Journal process locks", async () => {
  const sequence = []
  let storeInput
  const result = await initializeHarvesterOperationalStateStore({
    confirmed: true,
    directory: "/tmp/recovery-facts",
    processLockDirectory: "/tmp/process-locks",
    runtimeSessionId: "initializer-session",
    tradingMode: "testnet",
    acquireProcessLock: async (input) => {
      sequence.push("lock")
      assert.equal(input.journalDirectory, "/tmp/process-locks")
      assert.equal(input.globalDirectory, "/tmp/process-locks")
      assert.equal(input.broker, "binance")
      assert.equal(input.tradingMode, "testnet")
      return { ok: true,
release: async () => { sequence.push("release"); return { ok: true } } }
    },
    createStore: (input) => {
      storeInput = input
      return { initialize: async () => {
        sequence.push("initialize")
        return { ok: true,
data: { durable: true,
record: { sequence: "0",
digest: "a".repeat(64) } } }
      } }
    },
  })
  assert.equal(result.ok, true, result.errors?.map(({ message }) => message).join("; "))
  assert.deepEqual(sequence, ["lock", "initialize", "release"], "Operational State Store initialization must be committed under the same process locks used by runtime startup.")
  assert.deepEqual(storeInput, { directory: "/tmp/recovery-facts",
runtimeSessionId: "initializer-session" })
  assert.equal(result.data.sequence, "0")
  assert.equal(result.data.durable, true)
})

test("does not claim successful initialization when the store refuses to overwrite an existing ledger", async () => {
  let released = false
  const result = await initializeHarvesterOperationalStateStore({
    confirmed: true,
    directory: "/tmp/recovery-facts",
    processLockDirectory: "/tmp/process-locks",
    acquireProcessLock: async () => ({ ok: true,
release: async () => { released = true; return { ok: true } } }),
    createStore: () => ({ initialize: async () => ({ ok: false,
errors: [new Error("refuses to overwrite existing ledger")] }) }),
  })
  assert.equal(result.ok, false, "An existing ledger must never be overwritten.")
  assert.equal(released, true, "The process lock must be released after a refused initialization.")
})


test("does not claim genesis success if the process lock cannot be released", async () => {
  const result = await initializeHarvesterOperationalStateStore({
    confirmed: true,
    directory: "/tmp/recovery-facts",
    processLockDirectory: "/tmp/process-locks",
    acquireProcessLock: async () => ({
      ok: true,
      release: async () => ({ ok: false,
errors: [new Error("lock release failed")] }),
    }),
    createStore: () => ({
      initialize: async () => ({ ok: true,
data: { durable: true,
record: { sequence: "0",
digest: "a".repeat(64) } } }),
    }),
  })
  assert.equal(result.ok, false, "A committed genesis must not be reported as fully initialized while the exclusive process lock remains uncertain.")
})


test("requires the composition root to inject storage and process-lock adapters", async () => {
  const result = await initializeHarvesterOperationalStateStore({
    confirmed: true,
    directory: "/tmp/unused-operational-state",
    processLockDirectory: "/tmp/unused-process-locks",
    createStore: null,
    acquireProcessLock: null,
  })

  assert.equal(result.ok, false, "Initialization must not silently select infrastructure adapters from the use-case layer.")
  assert.match(
    result.errors[0].message,
    /requires.*(createStore|acquireProcessLock)/i,
    "Missing infrastructure adapters must produce an actionable dependency error.",
  )
})


test("rejects incomplete initialization configuration before acquiring a process lock", async () => {
  const result = await initializeHarvesterOperationalStateStore({
    confirmed: true,
    directory: " ",
    processLockDirectory: "/tmp/process-locks",
    acquireProcessLock: async () => { throw new Error("must not acquire"); },
    createStore: () => { throw new Error("must not create"); },
  })
  assert.equal(result.ok, false)
  assert.match(result.errors[0].message, /requires a directory/)
})

test("returns lock acquisition errors without creating the store", async () => {
  for (const lockResult of [
    {
      ok: false,
      errors: [new Error("lock busy")],
    },
    { ok: false },
  ]) {
    let created = false
    const result = await initializeHarvesterOperationalStateStore({
      confirmed: true,
      directory: "/tmp/recovery-facts",
      processLockDirectory: "/tmp/process-locks",
      acquireProcessLock: async () => lockResult,
      createStore: () => { created = true; return {} },
    })
    assert.equal(result.ok, false)
    assert.equal(created, false)
  }
})

test("rejects stores without an initialize capability and reports initialization exceptions", async () => {
  const invalidStore = await initializeHarvesterOperationalStateStore({
    confirmed: true,
    directory: "/tmp/recovery-facts",
    processLockDirectory: "/tmp/process-locks",
    acquireProcessLock: async () => ({
      ok: true,
      release: async () => ({ ok: true }),
    }),
    createStore: () => ({}),
  })
  assert.equal(invalidStore.ok, false)
  assert.match(invalidStore.errors[0].message, /store\.initialize/)

  const thrown = await initializeHarvesterOperationalStateStore({
    confirmed: true,
    directory: "/tmp/recovery-facts",
    processLockDirectory: "/tmp/process-locks",
    acquireProcessLock: async () => ({
      ok: true,
      release: async () => ({ ok: true }),
    }),
    createStore: () => ({ initialize: async () => { throw new Error("disk failure") } }),
  })
  assert.equal(thrown.ok, false)
  assert.match(thrown.errors[0].message, /disk failure/)
})

test("rejects unsuccessful and incomplete durable initialization acknowledgements", async () => {
  for (const initialize of [
    async () => ({ ok: false }),
    async () => ({
      ok: true,
      data: { durable: false },
    }),
  ]) {
    const result = await initializeHarvesterOperationalStateStore({
      confirmed: true,
      directory: "/tmp/recovery-facts",
      processLockDirectory: "/tmp/process-locks",
      acquireProcessLock: async () => ({
        ok: true,
        release: async () => ({ ok: true }),
      }),
      createStore: () => ({ initialize }),
    })
    assert.equal(result.ok, false)
  }
})

test("reports a thrown process-lock release failure after successful initialization", async () => {
  const result = await initializeHarvesterOperationalStateStore({
    confirmed: true,
    directory: "/tmp/recovery-facts",
    processLockDirectory: "/tmp/process-locks",
    acquireProcessLock: async () => ({
      ok: true,
      release: async () => { throw new Error("release transport failed") },
    }),
    createStore: () => ({
      initialize: async () => ({
        ok: true,
        data: {
          durable: true,
          record: {
            sequence: "0",
            digest: "b".repeat(64),
          },
        },
      }),
    }),
  })
  assert.equal(result.ok, false)
  assert.match(result.errors[0].message, /release transport failed/)
})
