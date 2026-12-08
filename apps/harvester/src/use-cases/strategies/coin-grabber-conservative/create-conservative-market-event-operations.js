import { toResult } from "@coinzilla/utils"

function getEventRecordMarketSymbol({ record }) {
  return record?.market?.symbol
}

function getUserDataEventSymbolCandidates({ event = {} } = {}) {
  const { executedOrder, order, fill, market, symbol, s } = event ?? {}
  return [
    getEventRecordMarketSymbol({ record: executedOrder }),
    getEventRecordMarketSymbol({ record: order }),
    getEventRecordMarketSymbol({ record: fill }),
    market?.symbol,
    symbol,
    s,
  ]
}

function getUserDataEventSymbol(event) {
  return getUserDataEventSymbolCandidates({ event })
    .find((symbol) => symbol !== undefined && symbol !== null)
}

function createMarketEventOperations({ context } = {}) {
  context.processMarketPrice = async ({ symbol, priceEvent } = {}) => {
    if (context.state.shutdownBuyGate !== true) {
      const protection = await context.refreshVolatilityProtectionIfNeeded({ symbol })
      if (!protection?.ok) {return protection}
    }
    return context.runTransition({ task: () => context.processMarketPriceTransition({
      symbol,
      priceEvent,
    }) })
  }
  context.processBookTicker = async ({ symbol, bookTicker } = {}) => {
    if (context.state.shutdownBuyGate !== true) {
      const protection = await context.refreshVolatilityProtectionIfNeeded({ symbol })
      if (!protection?.ok) {return protection}
    }
    return context.runTransition({ task: () => context.processMarketBookTransition({
      symbol,
      bookTicker,
    }) })
  }
  context.processUserDataEvent = ({ event, recoveryMode = false } = {}) =>
    context.runTransition({ task: async () => {
      const symbol = getUserDataEventSymbol(event)
      if (context.state.shutdownBuyGate === true) {
        context.invalidateShutdownSafety({
          ...(typeof symbol === "string" ? { symbol } : {}),
          reason: "LATE_ORDER_EXECUTION_EVIDENCE",
        })
      }
      return context.processUserDataEventTransition({
        event,
        recoveryMode,
      })
    } })
  context.evaluateLatest = ({ symbol, shutdownRecoveryOnly = false } = {}) =>
    context.runTransition({
      task: () => context.evaluateLatestTransition({
        symbol,
        shutdownRecoveryOnly,
      }),
    })
}

export { createMarketEventOperations, getUserDataEventSymbol }