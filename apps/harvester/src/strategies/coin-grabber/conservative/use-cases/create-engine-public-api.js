import { getConservativeStrategyActiveOrders } from "./create-cancellation-event-handlers.js"

export function createConservativeEnginePublicApi({ context } = {}) {
  return Object.freeze({
    processMarketPrice: context.processMarketPrice,
    waitForFreshMarketPrice: context.waitForFreshMarketPrice,
    processBookTicker: context.processBookTicker,
    beginShutdown: context.beginShutdown,
    waitForShutdownGate: context.waitForShutdownGate,
    auditShutdownSafety: context.auditShutdownSafety,
    getShutdownSafetySnapshot: context.getShutdownSafetySnapshot,
    processUserDataEvent: context.processUserDataEvent,
    reconcileOwnedOrders: context.reconcileOwnedOrders,
    reconcileRecoverySellsForShutdown: context.reconcileRecoverySellsForShutdown,
    auditShutdownRecoverySellCoverage: context.auditShutdownRecoverySellCoverage,
    getLegacyPositionReducerShutdownSymbols: context.getLegacyPositionReducerShutdownSymbols,
    auditLegacyPositionReducerShutdownSellCoverage:
      context.auditLegacyPositionReducerShutdownSellCoverage,
    cancelOwnedBuysForShutdown: context.cancelOwnedBuysForShutdown,
    reconcileOwnedOrdersForShutdown: context.reconcileOwnedOrdersForShutdown,
    cancelOwnedBuyOrdersForShutdown: context.cancelOwnedBuyOrdersForShutdown,
    cancelOwnedBuyOrdersForSafetyHalt: context.cancelOwnedBuyOrdersForSafetyHalt,
    stopAggressiveMarket: context.stopAggressiveMarket,
    resumeAggressiveMarket: context.resumeAggressiveMarket,
    isAggressiveMarketStopped: context.isAggressiveMarketStopped,
    processVolatilitySnapshot: context.processVolatilitySnapshot,
    getVolatilityProtectionState: ({ symbol } = {}) => context.state.volatilityProtection.get(symbol),
    getOperatorMarketSnapshots: context.getOperatorMarketSnapshots,
    evaluateLatest: context.evaluateLatest,
    resumeDeferredEvaluations: context.resumeDeferredEvaluations,
    getOrders: () => context.state.registry.orders,
    getActiveOrders: () => getConservativeStrategyActiveOrders({ state: context.state }),
    getOrderOwnership: ({ clientOrderId, brokerOrderId } = {}) =>
      context.state.registry.getOwnership({
        clientOrderId,
        brokerOrderId,
      }),
    getRecoveryIntents: () => Object.freeze({
      pausedMarkets: Object.freeze([...context.state.paused]),
      operatorPausedMarkets: Object.freeze([...context.state.operatorPausedMarkets]),
      replacementIntents: Object.freeze([...context.state.replacementIntents]),
      trailingBuyRepriceIntents: Object.freeze([...context.state.trailingBuyRepriceIntents]),
      deferredEvaluations: Object.freeze([...context.state.deferredEvaluations]),
    }),
    getPausedMarkets: () => [...context.state.paused],
    getOperatorPausedMarkets: () => [...context.state.operatorPausedMarkets],
    getOperatorBuyPauseState: () => Object.freeze({
      allBuysPaused: context.state.operatorAllBuysPaused,
      pausedMarkets: Object.freeze([...context.state.operatorBuyPausedMarkets]),
    }),
    pauseMarket: context.pauseMarket,
    resumeMarket: context.resumeMarket,
    pauseBuys: context.pauseBuys,
    resumeBuys: context.resumeBuys,
    getLastBuyPrice: ({ symbol } = {}) => context.state.lastBuyPrices.get(symbol),
  })
}