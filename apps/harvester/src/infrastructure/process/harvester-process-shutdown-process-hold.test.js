import assert from "node:assert/strict"
import test from "node:test"
import { createRuntimeShutdownHandler } from "./harvester-process-shutdown.js"

const createRuntimeShutdownHandlerWithProcessHold = createRuntimeShutdownHandler

function createRuntimeShutdownLogDependencies(events) {
  return {
    runtime: {
      stop: async () => ({
        ok: true,
        status: "STOPPED",
        data: { durableProcessStopAcknowledged: true },
      }),
    },
    logger: {
      system: ({ message }) => events.push(`system:${message}`),
      error: () => {},
    },
    eventPublisher: {
      publish: () => ({ ok: true }),
    },
    eventBus: {
      flush: async () => {
        events.push("event-bus-flush")
        return { ok: true }
      },
    },
    processLock: {
      release: async () => {
        events.push("process-lock-release")
        return {
          ok: true,
          released: true,
        }
      },
    },
    closeObservability: async () => [],
    closeLogger: async () => events.push("logger-close"),
    logTelegramNotificationSummary: () => {},
  }
}

function createProcessHoldRetryDependencies(calls) {
  let attempts = 0
  let holdHandle
  return {
    getAttempts: () => attempts,
    dependencies: {
      setIntervalFn: ({ callback, intervalMs }) => {
        calls.push(`process-hold-start:${intervalMs}`)
        holdHandle = { callback }
        return holdHandle
      },
      clearIntervalFn: (handle) => {
        assert.equal(handle, holdHandle)
        calls.push("process-hold-release")
      },
      runtime: {
        stop: async () => {
          calls.push("runtime-stop")
          attempts += 1
          if (attempts === 1) {
            return {
              ok: false,
              errors: [new Error("strategy safety is unresolved")],
            }
          }
          return {
            ok: true,
            status: "STOPPED",
            data: { durableProcessStopAcknowledged: true },
          }
        },
      },
      logger: {
        error: () => {},
        system: () => {},
      },
      eventPublisher: {
        publish: () => ({ ok: true }),
      },
      eventBus: {
        flush: async () => ({ ok: true }),
      },
      closeObservability: async () => [],
      closeLogger: async () => ({ ok: true }),
      processLock: {
        release: async () => {
          calls.push("process-lock-release")
          return {
            ok: true,
            released: true,
          }
        },
      },
      logTelegramNotificationSummary: () => {},
    },
  }
}

test("keeps the process alive after incomplete shutdown and releases the hold only after a successful retry", async () => {
  const calls = []
  const previousExitCode = process.exitCode
  const retry = createProcessHoldRetryDependencies(calls)
  process.exitCode = 0
  const handler = createRuntimeShutdownHandlerWithProcessHold(retry.dependencies)

  try {
    await handler("SIGTERM")
    assert.equal(process.exitCode, 1, "An unproven runtime stop must remain an unsuccessful shutdown.")
    assert.ok(calls.includes("process-hold-start:60000"), "The process must retain a referenced event-loop handle after incomplete shutdown.")
    assert.ok(calls.indexOf("process-hold-start:60000") < calls.indexOf("runtime-stop"), "The process hold must be established before asynchronous runtime shutdown begins.")
    assert.equal(calls.includes("process-hold-release"), false, "The process hold must not be released while shutdown is incomplete.")
    assert.equal(calls.includes("process-lock-release"), false, "The process lock must remain held while strategy safety is unresolved.")

    await handler("SIGTERM")
    assert.equal(retry.getAttempts(), 2, "A later signal must retry the failed runtime stop.")
    assert.equal(process.exitCode, 0, "A successful retry must clear the exit code set by the earlier incomplete attempt.")
    assert.ok(calls.includes("process-lock-release"), "The process lock may be released after all cleanup succeeds.")
    assert.equal(calls.at(-1), "process-hold-release", "The process hold must be released only after process-lock release succeeds.")
  } finally {
    process.exitCode = previousExitCode
  }
})

test("does not report process shutdown complete before shared cleanup and process-lock release", async () => {
  const events = []
  const previousExitCode = process.exitCode
  process.exitCode = 0
  try {
    await createRuntimeShutdownHandler(createRuntimeShutdownLogDependencies(events))("SIGTERM")
    assert.equal(events.includes("system:Shutdown completed."), false, "Runtime STOPPED must not be reported as completed process shutdown before shared cleanup and lock release.")
    assert.ok(events.includes("system:Harvester runtime stopped; process cleanup pending."), "The runtime-stop acknowledgement must be described without claiming process cleanup is complete.")
    assert.ok(events.indexOf("logger-close") < events.indexOf("process-lock-release"), "The process lock must remain held until logger closure succeeds.")
  } finally {
    process.exitCode = previousExitCode
  }
})

function createHoldReleaseRetryDependencies({ calls, errors }) {
  let clearAttempts = 0
  return {
    getClearAttempts: () => clearAttempts,
    dependencies: {
      setIntervalFn: () => ({ processHold: true }),
      clearIntervalFn: () => {
        clearAttempts += 1
        if (clearAttempts === 1) {
          throw new Error("process hold clear failed")
        }
        calls.push("process-hold-cleared")
      },
      runtime: {
        stop: async () => ({
          ok: true,
          status: "STOPPED",
          data: { durableProcessStopAcknowledged: true },
        }),
      },
      eventPublisher: {
        publish: () => ({ ok: true }),
      },
      eventBus: {
        flush: async () => ({ ok: true }),
      },
      processLock: {
        release: async () => {
          calls.push("process-lock-release")
          return {
            ok: true,
            released: true,
          }
        },
      },
      closeObservability: async () => [],
      closeLogger: async () => ({ ok: true }),
      logger: {
        system: () => {},
        error: (record) => errors.push(record),
      },
      logTelegramNotificationSummary: () => {},
    },
  }
}

test("retries process-hold release when clearing the timer fails after the process lock is released", async () => {
  const calls = []
  const errors = []
  const previousExitCode = process.exitCode
  process.exitCode = 0
  const retry = createHoldReleaseRetryDependencies({
    calls,
    errors,
  })
  const handler = createRuntimeShutdownHandlerWithProcessHold(retry.dependencies)

  try {
    await handler("SIGTERM")
    assert.equal(process.exitCode, 1,
      "A process-hold release failure must leave shutdown unsuccessful even after the process lock was released.")
    assert.equal(retry.getClearAttempts(), 1,
      "The first shutdown attempt must try to clear its referenced process hold.")
    assert.deepEqual(calls, ["process-lock-release"],
      "The process lock must be released before the process hold is cleared.")
    assert.equal(errors[0]?.message, "Unexpected process shutdown failure; shutdown completion remains unconfirmed.",
      "A failed hold release after lock release must not falsely claim that the process lock remains held.")

    await handler("SIGTERM")
    assert.equal(retry.getClearAttempts(), 2,
      "A later shutdown retry must retry clearing the process hold after the earlier clear operation failed.")
    assert.deepEqual(calls, ["process-lock-release", "process-hold-cleared"],
      "A successful retry must not repeat completed cleanup or process-lock release.")
    assert.equal(process.exitCode, 0,
      "A successful retry must restore the exit status captured before shutdown began.")
  } finally {
    process.exitCode = previousExitCode
  }
})
test("restores a pre-existing nonzero process exit code after an incomplete shutdown is retried successfully", async () => {
  const previousExitCode = process.exitCode
  let stopAttempts = 0
  process.exitCode = 2
  const handler = createRuntimeShutdownHandlerWithProcessHold({
    setIntervalFn: () => ({ processHold: true }),
    clearIntervalFn: () => {},
    runtime: {
      stop: async () => {
        stopAttempts += 1
        if (stopAttempts === 1) {
          return {
            ok: false,
            errors: [new Error("strategy shutdown remains unresolved")],
          }
        }
        return {
          ok: true,
          status: "STOPPED",
          data: { durableProcessStopAcknowledged: true },
        }
      },
    },
    logger: {
      system: () => {},
      error: () => {},
    },
    eventPublisher: {
      publish: () => ({ ok: true }),
    },
    eventBus: {
      flush: async () => ({ ok: true }),
    },
    processLock: {
      release: async () => ({
        ok: true,
        released: true,
      }),
    },
    closeObservability: async () => [],
    closeLogger: async () => ({ ok: true }),
    logTelegramNotificationSummary: () => {},
  })

  try {
    await handler("SIGTERM")
    assert.equal(process.exitCode, 1,
      "An incomplete shutdown must report failure while preserving the original exit status for a later retry.")
    await handler("SIGTERM")
    assert.equal(stopAttempts, 2,
      "A later signal must retry the failed runtime stop.")
    assert.equal(process.exitCode, 2,
      "A successful retry must restore the original nonzero exit status rather than replacing it with a different failure code.")
  } finally {
    process.exitCode = previousExitCode
  }
})
