import test from "node:test"
import assert from "node:assert/strict"
import { createGridShutdownParticipant } from "./create-shutdown-participant.js"
import {
  GRID_RUNTIME_ERROR_CODES,
  GridRuntimeError,
} from "../domain/runtime-error.js"

test("classic grid shutdown participant waits for terminal order cancellation", async () => {
  let stopped = false
  const runtime = {
    stop: async () => { stopped = true; return { stopped: true } },
    getSnapshot: () => ({ symbol: "TESTUSDT",
    stopped,
    levels: new Map([[10,
    { orders: [] }]]) }),
  }
  const participant = createGridShutdownParticipant({ runtime })
  assert.equal(participant.strategyId,
  "grid")
  assert.equal(participant.isSafeToShutdown(),
  false)
  const result = await participant.waitUntilSafe()
  assert.equal(result.ok,
  true)
  assert.equal(participant.isSafeToShutdown(),
  true)
})

test("classic grid shutdown participant rejects unresolved tracked orders", async () => {
  const runtime = {
    stop: async () => ({ stopped: true }),
    getSnapshot: () => ({ symbol: "TESTUSDT",
    stopped: true,
    levels: new Map([[10,
    { orders: [{ id: 1,
    side: "BUY" }] }]]) }),
  }
  const participant = createGridShutdownParticipant({ runtime })
  await assert.rejects(() => participant.waitUntilSafe(),
  (error) => error instanceof GridRuntimeError
    && error.code === GRID_RUNTIME_ERROR_CODES.SHUTDOWN_NOT_TERMINAL)
})


test("Grid shutdown participant stops every configured market runtime", async () => {
  const stoppedSymbols = []
  const createRuntime = (symbol) => ({
    async stop() {
      stoppedSymbols.push(symbol)
    },
    getSnapshot() {
      return {
        symbol,
        stopped: true,
        submissionUnresolved: false,
        fillReconciliationPendingCount: 0,
        levels: new Map(),
      }
    },
  })
  const runtimes = new Map([
    ["BTCUSDT", createRuntime("BTCUSDT")],
    ["ETHUSDT", createRuntime("ETHUSDT")],
  ])
  const participant = createGridShutdownParticipant({ runtimes })
  await participant.beginShutdown()
  const result = await participant.waitUntilSafe()
  assert.deepEqual(stoppedSymbols.sort(), ["BTCUSDT", "ETHUSDT"])
  assert.equal(result.snapshot.safeToShutdown, true)
  assert.equal(result.snapshot.activeOrderCount, 0)
})
