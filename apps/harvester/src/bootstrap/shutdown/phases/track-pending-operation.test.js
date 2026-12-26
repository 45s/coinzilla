import assert from "node:assert/strict"
import test from "node:test"

import {
  getPendingPhaseOperationsSnapshot,
  trackPendingPhaseOperation,
} from "./track-pending-operation.js"

test("exposes bounded pending-operation identity and timing", () => {
  const pendingPhaseOperations = new Map()
  trackPendingPhaseOperation({
    pendingPhaseOperations,
    phase: "USER_DATA_DRAIN_FINAL",
    operationPromise: new Promise(() => {}),
    startedAt: 20,
    timeoutMs: 1_000,
  })

  assert.deepEqual(
    getPendingPhaseOperationsSnapshot({
      pendingPhaseOperations,
      now: () => 75,
    }),
    [{
      phase: "USER_DATA_DRAIN_FINAL",
      status: "PENDING",
      pendingOperation: true,
      startedAt: 20,
      timeoutMs: 1_000,
      elapsedMs: 55,
    }],
    "Pending diagnostics must identify the phase and preserve its bounded timing facts.",
  )
})

test("settling an older operation cannot clear a newer operation for the same phase", async () => {
  const pendingPhaseOperations = new Map()
  let resolveOlder
  let resolveNewer
  const olderOperation = new Promise((resolve) => {
    resolveOlder = resolve
  })
  const newerOperation = new Promise((resolve) => {
    resolveNewer = resolve
  })

  trackPendingPhaseOperation({
    pendingPhaseOperations,
    phase: "MARKET_WORK_DRAIN",
    operationPromise: olderOperation,
    startedAt: 10,
    timeoutMs: 100,
  })
  trackPendingPhaseOperation({
    pendingPhaseOperations,
    phase: "MARKET_WORK_DRAIN",
    operationPromise: newerOperation,
    startedAt: 20,
    timeoutMs: 100,
  })

  resolveOlder()
  await olderOperation
  await Promise.resolve()

  assert.equal(
    pendingPhaseOperations.get("MARKET_WORK_DRAIN").operationPromise,
    newerOperation,
    "An older settled operation must not erase the currently tracked attempt.",
  )

  resolveNewer()
  await newerOperation
  await Promise.resolve()
  assert.equal(pendingPhaseOperations.has("MARKET_WORK_DRAIN"), false, "The matching settled operation must clear its own pending record.")
})
