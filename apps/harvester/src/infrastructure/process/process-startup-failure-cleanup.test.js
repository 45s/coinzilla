import assert from "node:assert/strict"
import nodeTest from "node:test"
import {
  closeStartupLogger,
  flushStartupEventBus,
  releaseStartupProcessLockAfterLogger,
} from "./process-startup-failure-cleanup.js"

nodeTest("flushes startup EventBus evidence and reports a failed flush without throwing", async () => {
  const calls = []
  const errors = await flushStartupEventBus({
    eventBus: {
      flush: async () => {
        calls.push("flush")
        return {
          ok: false,
          errors: [new Error("EventBus flush failed")],
        }
      },
    },
    logger: {
      error: (entry) => calls.push(entry.message),
    },
  })
  assert.equal(calls[0], "flush", "Startup evidence must be flushed before resource closure.")
  assert.equal(errors.length, 1, "A failed flush must remain visible to startup cleanup.")
})

nodeTest("does not release the process lock until startup cleanup and logger closure are complete", async () => {
  let releaseCalls = 0
  const processLock = {
    release: async () => {
      releaseCalls += 1
      return {
        ok: true,
        released: true,
      }
    },
  }
  const skipped = await releaseStartupProcessLockAfterLogger({
    cleanupErrors: [new Error("EventBus close failed")],
    runtimeStartAttempted: false,
    loggerClosed: true,
    processLock,
    logger: {},
  })
  assert.deepEqual(skipped, [], "Incomplete cleanup must leave the process lock retained.")
  assert.equal(releaseCalls, 0, "The process lock must not be released after cleanup failure.")

  const released = await releaseStartupProcessLockAfterLogger({
    cleanupErrors: [],
    runtimeStartAttempted: false,
    loggerClosed: true,
    processLock,
    logger: {},
  })
  assert.deepEqual(released, [], "Fully confirmed startup cleanup may release the process lock.")
  assert.equal(releaseCalls, 1, "The process lock must be released only after cleanup and logger closure.")
})

nodeTest("treats logger close failure as incomplete cleanup", async () => {
  const result = await closeStartupLogger({
    closeLogger: async () => ({
      ok: false,
      errors: [new Error("Transport close failed")],
    }),
    logger: {
      error: () => undefined,
    },
  })
  assert.equal(result, false, "A failed logger close must be reported as incomplete.")
})
