import assert from "node:assert/strict"
import test from "node:test"
import { StrategyId } from "../../../shared/domain/strategy-ids.js"
import { validateLegacyPositionReducerRecoverySellCancellationScope } from "./validate-recovery-sell-cancellation-scope.js"

test("does not apply LPR cancellation ownership rules to another strategy", async () => {
  let pauseCalls = 0
  const result = await validateLegacyPositionReducerRecoverySellCancellationScope({
    context: { pause: async () => { pauseCalls += 1 } },
    symbol: "ADAUSDT",
    strategyId: StrategyId.COIN_GRABBER,
  })
  assert.equal(result, undefined, "The LPR cancellation validator must not impose its Position/cycle contract on Coin Grabber.")
  assert.equal(pauseCalls, 0, "A non-LPR order must not trigger an LPR safety pause.")
})

test("requires Position and cycle identity before an LPR recovery SELL cancellation", async () => {
  const pauses = []
  const result = await validateLegacyPositionReducerRecoverySellCancellationScope({
    context: { pause: async (input) => { pauses.push(input) } },
    symbol: "ADAUSDT",
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    positionId: "position-1",
  })
  assert.equal(result.ok, false, "An LPR recovery SELL without its cycle identity must fail closed.")
  assert.equal(pauses.length, 1, "The failed ownership check must latch exactly one market safety pause.")
  assert.equal(pauses[0].reason, "LEGACY_POSITION_REDUCER_RECOVERY_SELL_CANCELLATION_OWNERSHIP_UNAVAILABLE", "The pause reason must identify the missing LPR cancellation ownership.")
  assert.equal(pauses[0].error.code, "HARVESTER_RECOVERY_SELL_OWNERSHIP_UNAVAILABLE", "The failure must preserve the stable ownership error code.")
})

test("accepts a fully scoped LPR recovery SELL cancellation", async () => {
  let pauseCalls = 0
  const result = await validateLegacyPositionReducerRecoverySellCancellationScope({
    context: { pause: async () => { pauseCalls += 1 } },
    symbol: "ADAUSDT",
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    positionId: "position-1",
    cycleId: "cycle-1",
  })
  assert.equal(result, undefined, "A cancellation with both canonical Position and cycle identities must proceed to the next validation boundary.")
  assert.equal(pauseCalls, 0, "A valid LPR cancellation scope must not pause the market.")
})
