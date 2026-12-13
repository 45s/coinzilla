import assert from "node:assert/strict"
import test from "node:test"
import { validateLegacyPositionReducerRecoverySellCancellationScope } from "./validate-recovery-sell-cancellation-scope.js"

test("does not apply LPR cancellation scope policy to another strategy", async () => {
  const result = await validateLegacyPositionReducerRecoverySellCancellationScope({
    context: {},
    symbol: "ADAUSDT",
    strategyId: "coin-grabber",
  })
  assert.equal(result, undefined)
})

test("fails closed and pauses when LPR cancellation lacks Position or cycle ownership", async () => {
  const pauses = []
  const result = await validateLegacyPositionReducerRecoverySellCancellationScope({
    context: {
      pause: async (input) => pauses.push(input),
    },
    symbol: "ADAUSDT",
    strategyId: "legacy-position-reducer",
    positionId: "position-1",
  })
  assert.equal(result.ok, false)
  assert.equal(pauses.length, 1)
  assert.equal(pauses[0].reason, "LEGACY_POSITION_REDUCER_RECOVERY_SELL_CANCELLATION_OWNERSHIP_UNAVAILABLE")
})
