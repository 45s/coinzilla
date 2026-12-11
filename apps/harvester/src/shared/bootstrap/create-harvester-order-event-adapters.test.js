import assert from "node:assert/strict"
import test from "node:test"
import { StrategyId } from "../domain/strategy-ids.js"
import { createHarvesterOrderEventAdapters } from "./create-harvester-order-event-adapters.js"

test("composes one public order-event adapter for each canonical strategy identity", () => {
  const adapters = createHarvesterOrderEventAdapters({
    state: {
      completedRecoverySellSymbols: new Set(),
      completedRecoverySellOrdersBySymbol: new Map(),
    },
    dependencies: {},
    recordBuyExecutionFill: () => {},
    recordSellExecutionFill: () => {},
    latchLegacyPositionReducerStop: async () => ({
      ok: true,
      data: {
        durable: true,
      },
    }),
  })
  assert.equal(
    adapters.byStrategyId[StrategyId.COIN_GRABBER],
    adapters.defaultOrderEventAdapter,
    "Unowned legacy order events must retain the Conservative default adapter.",
  )
  assert.equal(typeof adapters.byStrategyId[StrategyId.COIN_GRABBER_AGGRESSIVE].applyExecutionFill, "function", "Aggressive order events must resolve to the Aggressive public adapter.")
  assert.equal(typeof adapters.byStrategyId[StrategyId.LEGACY_POSITION_REDUCER].reconcileTerminalOrder, "function", "LPR terminal events must resolve to the LPR public adapter.")
})
