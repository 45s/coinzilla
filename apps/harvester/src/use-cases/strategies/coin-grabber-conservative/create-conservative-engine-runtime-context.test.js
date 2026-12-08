import assert from "node:assert/strict"
import nodeTest from "node:test"
import {
  createMarketVolatilityRuntime,
  createSerializedTransitionQueue,
} from "./create-conservative-engine-runtime-context.js"

nodeTest("enables volatility protection only when market data capability is injected", () => {
  const runtime = createMarketVolatilityRuntime({
    dependencies: {
      getVolatilityData: () => ({ ok: true }),
    },
    pairs: {
      ADAUSDT: {
        enabled: true,
      },
      DOGEUSDT: {
        enabled: false,
      },
    },
  })
  assert.equal(runtime.volatilityProtectionEnabled, true, "The injected volatility-data capability enables the feature.")
  assert.equal(runtime.isVolatilityProtectionEnabledForSymbol({ symbol: "ADAUSDT" }), true, "Configured enabled markets must be eligible.")
  assert.equal(runtime.isVolatilityProtectionEnabledForSymbol({ symbol: "DOGEUSDT" }), false, "Disabled markets must not be eligible.")
})

nodeTest("serializes concurrent transition tasks and continues after a rejected task", async () => {
  const runTransition = createSerializedTransitionQueue()
  const calls = []
  let releaseFirst
  const firstGate = new Promise((resolve) => {
    releaseFirst = resolve
  })
  const first = runTransition({
    task: async () => {
      calls.push("first:start")
      await firstGate
      calls.push("first:end")
      throw new Error("Expected first transition failure")
    },
  })
  const second = runTransition({
    task: async () => {
      calls.push("second")
      return { ok: true }
    },
  })
  await Promise.resolve()
  assert.deepEqual(calls, ["first:start"], "A later transition must wait for the active transition.")
  releaseFirst()
  await assert.rejects(first, /Expected first transition failure/)
  const secondResult = await second
  assert.equal(secondResult.ok, true, "A rejected transition must not poison the queue.")
  assert.deepEqual(calls, ["first:start", "first:end", "second"], "Queued work must continue in submission order.")
})
