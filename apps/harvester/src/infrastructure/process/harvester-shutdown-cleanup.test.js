import assert from "node:assert/strict"
import test from "node:test"
import { logSystem,
  runPostStopResourcesCleanup } from "./harvester-shutdown-cleanup.js"

function dependencies(overrides = {}) {
  return {
    shutdownState: new Map(),
    runtimeSessionId: "session-1",
    eventBus: { flush: async () => ({ ok: true }) },
    telegramNotifications: { close: async () => ({ ok: true }) },
    logger: { system() {},
      info() {},
      error() {},
      debug() {} },
    logTelegramNotificationSummary() {},
    closeObservability: async () => [],
    closeLogger: async () => ({ ok: true }),
    processLock: { release: async () => ({ ok: true,
      released: true }) },
    cleanupTimeoutMs: 1_000,
    observabilityCleanupTimeoutMs: 1_000,
    setTimeoutFn: setTimeout,
    clearTimeoutFn: clearTimeout,
    fallbackDiagnostics() {},
    ...overrides,
  }
}

async function withExitCodeRestored(operation) {
  const previous = process.exitCode
  try {
    return await operation()
  } finally {
    process.exitCode = previous
  }
}

test("completes delivery, observability and explicit process-lock cleanup in order", async () => {
  const calls = []
  const input = dependencies({
    eventBus: { flush: async () => { calls.push("flush"); return { ok: true } } },
    telegramNotifications: { close: async () => { calls.push("telegram"); return { ok: true } } },
    closeObservability: async () => { calls.push("observability"); return [] },
    closeLogger: async () => { calls.push("logger"); return { ok: true } },
    processLock: { release: async () => { calls.push("lock"); return { ok: true,
      released: true } } },
  })
  assert.equal(await runPostStopResourcesCleanup(input), true)
  assert.deepEqual(calls, ["flush", "telegram", "observability", "logger", "lock"])
  assert.equal(await runPostStopResourcesCleanup(input), true)
  assert.equal(calls.length, 5)
})

test("stops before notification and process cleanup when EventBus durability is unavailable", async () => {
  await withExitCodeRestored(async () => {
    const calls = []
    const input = dependencies({
      eventBus: {},
      telegramNotifications: { close: async () => { calls.push("telegram"); return { ok: true } } },
      closeObservability: async () => { calls.push("observability"); return [] },
    })
    assert.equal(await runPostStopResourcesCleanup(input), false)
    assert.deepEqual(calls, [])
  })
})

test("fails closed when notification delivery or observability cleanup is unconfirmed", async () => {
  await withExitCodeRestored(async () => {
    const notificationFailure = dependencies({ telegramNotifications: { close: async () => false } })
    assert.equal(await runPostStopResourcesCleanup(notificationFailure), false)
    const observabilityFailure = dependencies({ closeObservability: async () => undefined })
    assert.equal(await runPostStopResourcesCleanup(observabilityFailure), false)
  })
})

test("requires an explicit process logger close and accepts an absent process lock", async () => {
  await withExitCodeRestored(async () => {
    const loggerFailure = dependencies({ closeLogger: undefined })
    assert.equal(await runPostStopResourcesCleanup(loggerFailure), false)
    const noLock = dependencies({ processLock: undefined })
    assert.equal(await runPostStopResourcesCleanup(noLock), true)
  })
})

test("logs through the system channel with an info fallback", () => {
  const entries = []
  logSystem({ logger: { system: (entry) => entries.push(entry),
    info: () => assert.fail() },
    message: "system" })
  logSystem({ logger: { info: (entry) => entries.push(entry) },
    message: "info" })
  assert.deepEqual(entries, [{ message: "system" }, { message: "info" }])
})
