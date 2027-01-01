import assert from "node:assert/strict"
import nodeTest from "node:test"
import {
  classifyJournalFlushFailure,
  closeJournalService,
  logSystem,
  logTelegramNotificationSummary,
  releaseProcessLock,
} from "./process-resource-cleanup.js"

nodeTest("classifies journal write failures as non-retryable durability failures", () => {
  assert.deepEqual(classifyJournalFlushFailure({
    status: {
      writeFailed: true,
    },
  }), {
    category: "DURABILITY",
    stage: "JOURNAL_WRITE_FAILURE",
    retryable: false,
  })
})

nodeTest("confirms Journal closure only after a durable close acknowledgement", async () => {
  const calls = []
  const result = await closeJournalService({
    journalService: {
      status: {
        enabled: true,
      },
      close: async () => {
        calls.push("close")
        return {
          ok: true,
          closed: true,
          durable: true,
        }
      },
    },
  })
  assert.equal(result.journalClosed, true, "The Journal must confirm durable closure.")
  assert.deepEqual(result.errors, [], "A durable close acknowledgement must not produce cleanup errors.")
  assert.deepEqual(calls, ["close"], "The resource close capability must be invoked exactly once.")
})

nodeTest("retains the process lock when any prerequisite shutdown acknowledgement is missing", async () => {
  let releaseCalls = 0
  const errors = await releaseProcessLock({
    processLock: {
      release: async () => {
        releaseCalls += 1
        return {
          ok: true,
          released: true,
        }
      },
    },
    allowProcessLockRelease: true,
    journalClosed: true,
    eventBusClosed: false,
    tradingHistoryApiClosed: true,
    databaseClosed: true,
  })
  assert.equal(releaseCalls, 0, "The process lock must not be released before EventBus shutdown is confirmed.")
  assert.match(errors[0].message, /EventBus shutdown was not confirmed/)
})

nodeTest("releases the process lock only after all resource acknowledgements are confirmed", async () => {
  let releaseCalls = 0
  const errors = await releaseProcessLock({
    processLock: {
      release: async () => {
        releaseCalls += 1
        return {
          ok: true,
          released: true,
        }
      },
    },
    allowProcessLockRelease: true,
    journalClosed: true,
    eventBusClosed: true,
    tradingHistoryApiClosed: true,
    databaseClosed: true,
  })
  assert.equal(releaseCalls, 1, "The lock should be released exactly once after all prerequisites pass.")
  assert.deepEqual(errors, [], "Confirmed lock release must not report cleanup errors.")
})


nodeTest("logs system messages through the system logger or its info fallback", () => {
  const calls = []
  logSystem({
    logger: { system: (message) => calls.push(["system", message]) },
    message: "shutdown started",
  })
  logSystem({
    logger: { info: (message) => calls.push(["info", message]) },
    message: "shutdown fallback",
  })
  assert.deepEqual(calls, [
    ["system", "shutdown started"],
    ["info", "shutdown fallback"],
  ])
})

nodeTest("keeps optional Telegram diagnostics isolated from shutdown", () => {
  const calls = []
  logTelegramNotificationSummary({
    notifications: { getDiagnostics: () => ({ delivered: 2 }) },
    logger: { info: (entry) => calls.push(entry) },
  })
  logTelegramNotificationSummary({
    notifications: {},
    logger: { info: () => calls.push("must not log") },
  })
  logTelegramNotificationSummary({
    notifications: { getDiagnostics: () => { throw new Error("diagnostics unavailable") } },
    logger: { info: () => calls.push("must not escape") },
  })
  assert.deepEqual(calls, [{
    message: "Telegram notification delivery summary",
    delivered: 2,
  }])
})


nodeTest("accepts an already-released process lock as confirmed cleanup", async () => {
  const errors = await releaseProcessLock({
    processLock: {
      release: async () => ({
        ok: true,
        released: false,
        alreadyReleased: true,
      }),
    },
    allowProcessLockRelease: true,
    journalClosed: true,
    eventBusClosed: true,
    tradingHistoryApiClosed: true,
    databaseClosed: true,
  })
  assert.deepEqual(errors, [])
})
