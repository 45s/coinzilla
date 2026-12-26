import { handleConservativeOrderStatus } from "./create-order-status-workflow.js"

export function createConservativeOrderEventAdapter({
  state,
  updateTradingAccounting,
  recordBuyExecutionFill,
  recordSellExecutionFill,
  dependencies,
} = {}) {
  return Object.freeze({
    requiresProviderProvenance: updateTradingAccounting?.requiresProviderProvenance === true,
    handleOrderStatus: (options = {}) => handleConservativeOrderStatus({
      dependencies,
      ...options,
    }),
    async applyExecutionFill({ fill } = {}) {
      const accounting = await updateTradingAccounting({ fill })
      if (accounting?.ok !== true) {
        return accounting
      }
      if (fill.side === "BUY") {
        recordBuyExecutionFill({ fill })
        state.completedRecoverySellSymbols.delete(fill.market.symbol)
        state.completedRecoverySellOrdersBySymbol.delete(fill.market.symbol)
      } else if (fill.side === "SELL") {
        recordSellExecutionFill({ fill })
      }
      return accounting
    },
    async reconcileTerminalOrder() {
      return undefined
    },
  })
}
