import test from "node:test"
import assert from "node:assert/strict"
import { createClassicSpotGridShutdownParticipant } from "./create-shutdown-participant.js"

test("classic grid shutdown participant waits for terminal order cancellation", async () => {
  let stopped = false
  const runtime = {
    stop: async () => { stopped = true; return { stopped: true } },
    getSnapshot: () => ({ symbol: "TESTUSDT", stopped, levels: new Map([[10, { orders: [] }]]) }),
  }
  const participant = createClassicSpotGridShutdownParticipant({ runtime })
  assert.equal(participant.strategyId, "classic-spot-grid")
  assert.equal(participant.isSafeToShutdown(), false)
  const result = await participant.waitUntilSafe()
  assert.equal(result.ok, true)
  assert.equal(participant.isSafeToShutdown(), true)
})

test("classic grid shutdown participant rejects unresolved tracked orders", async () => {
  const runtime = {
    stop: async () => ({ stopped: true }),
    getSnapshot: () => ({ symbol: "TESTUSDT", stopped: true, levels: new Map([[10, { orders: [{ id: 1, side: "BUY" }] }]]) }),
  }
  const participant = createClassicSpotGridShutdownParticipant({ runtime })
  await assert.rejects(() => participant.waitUntilSafe(), /terminal state/)
})
