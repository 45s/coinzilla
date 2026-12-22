import { StrategyId } from "../domain/strategy-ids.js"
import { createConservativeOrderEventAdapter } from "../../strategies/coin-grabber/conservative/index.js"
import { createAggressiveOrderEventAdapter } from "../../strategies/coin-grabber/aggressive/index.js"
import { createLegacyPositionReducerOrderEventAdapter } from "../../strategies/legacy-position-reducer/index.js"

export function createHarvesterOrderEventAdapters({
  state,
  dependencies,
  recordBuyExecutionFill,
  recordSellExecutionFill,
  latchLegacyPositionReducerStop,
} = {}) {
  const conservative = createConservativeOrderEventAdapter({
    state,
    updateTradingAccounting: dependencies.updateTradingAccounting,
    recordBuyExecutionFill,
    recordSellExecutionFill,
    dependencies,
  })
  const aggressive = createAggressiveOrderEventAdapter({
    updateAggressiveTradingAccounting: dependencies.updateAggressiveTradingAccounting,
    resolveAggressiveSellFillAllocations: dependencies.resolveAggressiveSellFillAllocations,
    reconcileAggressiveGridBuyOrderTerminal: dependencies.reconcileAggressiveGridBuyOrderTerminal,
    reconcileAggressiveGridSellOrderTerminal: dependencies.reconcileAggressiveGridSellOrderTerminal,
    recordBuyExecutionFill,
    recordSellExecutionFill,
  })
  const legacyPositionReducer = Object.freeze({
    ...createLegacyPositionReducerOrderEventAdapter({
      updateLegacyPositionReducerAccounting: dependencies.updateLegacyPositionReducerAccounting,
      recordSellExecutionFill,
      reconcileLegacyPositionReducerMixedSell: dependencies.legacyPositionReducerWorkflow?.reconcileTerminalMixedSellFromCanonicalOrder ?? dependencies.reconcileLegacyPositionReducerMixedSell,
      latchLegacyPositionReducerStop,
    }),
    ...(typeof dependencies.handleLegacyPositionReducerOrderStatus === "function"
      ? { handleOrderStatus: dependencies.handleLegacyPositionReducerOrderStatus }
      : {}),
  })
  return Object.freeze({
    defaultOrderEventAdapter: conservative,
    byStrategyId: Object.freeze({
      [StrategyId.COIN_GRABBER]: conservative,
      [StrategyId.COIN_GRABBER_AGGRESSIVE]: aggressive,
      [StrategyId.LEGACY_POSITION_REDUCER]: legacyPositionReducer,
    }),
  })
}
