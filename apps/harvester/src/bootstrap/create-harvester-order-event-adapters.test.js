import assert from "node:assert/strict"
import test from "node:test"
import { StrategyId } from "../shared/domain/strategy-ids.js"
import { handleLegacyPositionReducerOrderStatus } from "../strategies/legacy-position-reducer/index.js"
import { createHarvesterOrderEventAdapters } from "./create-harvester-order-event-adapters.js"

test("composes isolated public order-event adapters for all strategy identities", async () => {
  const calls = []
  const state = {
    completedRecoverySellSymbols: new Set(),
    completedRecoverySellOrdersBySymbol: new Map(),
  }
  const adapters = createHarvesterOrderEventAdapters({
    state,
    dependencies: {
      updateTradingAccounting: async () => {
        calls.push("conservative")
        return {
          ok: true,
        }
      },
      updateAggressiveTradingAccounting: async () => {
        calls.push("aggressive")
        return {
          ok: true,
        }
      },
      updateLegacyPositionReducerAccounting: async () => {
        calls.push("legacy-position-reducer")
        return {
          ok: true,
        }
      },
      resolveAggressiveSellFillAllocations: () => [],
    },
    recordBuyExecutionFill: () => {},
    recordSellExecutionFill: () => {},
  })
  assert.equal(adapters.defaultOrderEventAdapter, undefined,
    "Unowned orders must never default to Conservative accounting.")
  assert.equal(typeof adapters.byStrategyId[StrategyId.GRID].applyExecutionFill, "function")
  assert.equal(typeof adapters.byStrategyId[StrategyId.GRID].reconcileTerminalOrder, "function")
  await adapters.byStrategyId[StrategyId.COIN_GRABBER].applyExecutionFill({
    fill: {
      side: "BUY",
      market: {
        symbol: "ADAUSDT",
      },
    },
  })
  await adapters.byStrategyId[StrategyId.COIN_GRABBER_AGGRESSIVE].applyExecutionFill({
    fill: {
      side: "BUY",
    },
  })
  await adapters.byStrategyId[StrategyId.LEGACY_POSITION_REDUCER].applyExecutionFill({
    fill: {
      side: "BUY",
    },
  })
  assert.deepEqual(calls, ["conservative", "aggressive", "legacy-position-reducer"])
})


test("binds the public LPR order-status handler by default to only the LPR adapter", () => {
  const adapters = createHarvesterOrderEventAdapters({
    state: {
      completedRecoverySellSymbols: new Set(),
      completedRecoverySellOrdersBySymbol: new Map(),
    },
    dependencies: {
      updateTradingAccounting: async () => ({ ok: true }),
      updateAggressiveTradingAccounting: async () => ({ ok: true }),
      updateLegacyPositionReducerAccounting: async () => ({ ok: true }),
    },
    recordBuyExecutionFill: () => {},
    recordSellExecutionFill: () => {},
  })

  assert.equal(
    adapters.byStrategyId[StrategyId.LEGACY_POSITION_REDUCER].handleOrderStatus,
    handleLegacyPositionReducerOrderStatus,
  )
  assert.equal(
    adapters.byStrategyId[StrategyId.COIN_GRABBER_AGGRESSIVE].handleOrderStatus,
    undefined,
  )
})

test("binds order-status capabilities to the owning strategy adapter", () => {
  const handleLegacyStatus = async () => null
  const adapters = createHarvesterOrderEventAdapters({
    state: {
      completedRecoverySellSymbols: new Set(),
      completedRecoverySellOrdersBySymbol: new Map(),
    },
    dependencies: {
      updateTradingAccounting: async () => ({ ok: true }),
      updateAggressiveTradingAccounting: async () => ({ ok: true }),
      updateLegacyPositionReducerAccounting: async () => ({ ok: true }),
      handleLegacyPositionReducerOrderStatus: handleLegacyStatus,
    },
    recordBuyExecutionFill: () => {},
    recordSellExecutionFill: () => {},
  })
  assert.equal(adapters.defaultOrderEventAdapter, undefined,
    "The default adapter must not silently attribute unowned orders to Conservative.")
  assert.equal(
    adapters.byStrategyId[StrategyId.LEGACY_POSITION_REDUCER].handleOrderStatus,
    handleLegacyStatus,
  )
  assert.equal(
    adapters.byStrategyId[StrategyId.COIN_GRABBER_AGGRESSIVE].handleOrderStatus,
    undefined,
    "Aggressive must not inherit the Conservative or Legacy Position Reducer order-status lifecycle.",
  )
})
