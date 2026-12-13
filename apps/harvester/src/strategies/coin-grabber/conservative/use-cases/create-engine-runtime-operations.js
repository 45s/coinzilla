import { toResult } from "@coinzilla/utils"
import { createConservativeOperatorMarketSnapshotsGetter } from "./create-operator-market-snapshots.js"
import { createMarketEventOperations } from "./create-market-event-operations.js"

function createShutdownSafetyOperations({ context } = {}) {
  const {
    reconcileOwnedOrders,
    cancelOwnedBuyOrdersForShutdown,
    cancelOwnedBuysForShutdown,
    reconcileOwnedOrdersForShutdown,
    reconcileRecoverySellsForShutdown,
    cancelOwnedSellsForShutdown,
    auditOwnedSellTerminality,
  } = context
  context.reconcileOwnedOrders = (options = {}) => {
    context.invalidateShutdownSafety({
      ...(typeof options.symbol === "string" ? { symbol: options.symbol } : {}),
      ...(Array.isArray(options.symbols) ? { symbols: options.symbols } : {}),
      reason: "OWNED_ORDER_RECONCILIATION",
    })
    return reconcileOwnedOrders(options)
  }
  context.cancelOwnedBuyOrdersForShutdown = (options = {}) => {
    context.invalidateShutdownSafety({
      ...(typeof options.symbol === "string" ? { symbol: options.symbol } : {}),
      reason: "OWNED_BUY_CANCELLATION",
    })
    return cancelOwnedBuyOrdersForShutdown(options)
  }
  context.reconcileRecoverySellsForShutdown = (options = {}) => {
    context.invalidateShutdownSafety({
      ...(Array.isArray(options.symbols) ? { symbols: options.symbols } : {}),
      reason: "RECOVERY_SELL_RECONCILIATION",
    })
    return reconcileRecoverySellsForShutdown(options)
  }
  context.cancelOwnedBuysForShutdown = (options = {}) => {
    context.invalidateShutdownSafety({
      ...(typeof options.symbol === "string" ? { symbols: [options.symbol] } : {}),
      reason: "ALL_OWNED_BUY_CANCELLATION",
    })
    return cancelOwnedBuysForShutdown(options)
  }
  context.reconcileOwnedOrdersForShutdown = (options = {}) => {
    context.invalidateShutdownSafety({
      ...(typeof options.symbol === "string" ? { symbols: [options.symbol] } : {}),
      reason: "ALL_OWNED_ORDER_RECONCILIATION",
    })
    return reconcileOwnedOrdersForShutdown(options)
  }
  context.cancelOwnedSellsForShutdown = (options = {}) => {
    context.invalidateShutdownSafety({
      ...(Array.isArray(options.symbols) ? { symbols: options.symbols } : {}),
      reason: "OWNED_SELL_CANCELLATION",
    })
    return cancelOwnedSellsForShutdown(options)
  }
  context.auditOwnedSellTerminality = (options = {}) => auditOwnedSellTerminality(options)
  context.resumeDeferredEvaluations = () => context.runTransition({
    task: async () => {
      if (context.state.shutdownBuyGate === true) {
        return toResult({
          data: {
            results: [],
            skipped: true,
            reason: "CONSERVATIVE_SHUTDOWN_BUY_GATE_ACTIVE",
          },
        })
      }
      const results = []
      for (const symbol of [...context.state.deferredEvaluations]) {
        const result = await context.evaluateLatestTransition({ symbol })
        results.push({ symbol,
result })
      }
      return toResult({ data: { results } })
    },
  })
}

function createAggressiveStopOperations({ context } = {}) {
  const { dependencies } = context
  const { createAggressiveStopWorkflow } = dependencies
  if (typeof createAggressiveStopWorkflow !== "function") {
    if (Object.keys(dependencies.aggressivePairs ?? {}).length > 0) {
      throw new Error("Configured Aggressive markets require the shared bootstrap to inject the Aggressive stop capability")
    }
    return
  }
  const workflow = createAggressiveStopWorkflow({
    aggressivePairs: dependencies.aggressivePairs ?? {},
    stoppedMarkets: context.aggressiveStoppedMarkets,
    getCurrentMarketMetadata: context.getCurrentMarketMetadata,
    getOrders: () => context.state.registry.orders,
    getOwnership: (identity) => context.state.registry.getOwnership(identity),
    getAggressiveGridState: dependencies.getAggressiveGridState ?? (() => undefined),
    getAggressiveInventoryBasisLedger: dependencies.getAggressiveInventoryBasisLedger ?? (() => undefined),
    runTransition: context.runTransition,
    cancelOwnedBuyOrdersForShutdown: context.cancelOwnedBuyOrdersForShutdown,
    reconcileOwnedOrders: context.reconcileOwnedOrders,
    evaluateLatest: context.evaluateLatest,
  })
  context.stopAggressiveMarket = workflow.stopAggressiveMarket
  context.resumeAggressiveMarket = workflow.resumeAggressiveMarket
  context.isAggressiveMarketStopped = workflow.isAggressiveMarketStopped
}

function createConservativeEngineRuntimeOperations({ context } = {}) {
  createMarketEventOperations({ context })
  createShutdownSafetyOperations({ context })
  createAggressiveStopOperations({ context })
  const { dependencies } = context
  context.getOperatorMarketSnapshots = createConservativeOperatorMarketSnapshotsGetter({
    state: context.state,
    pairs: context.pairs,
    runTransition: context.runTransition,
    getCurrentMarketMetadata: context.getCurrentMarketMetadata,
    isMarketPriceFresh: dependencies.isMarketPriceFresh,
    isMarketBookFresh: dependencies.isMarketBookFresh,
    hasBlockingOpenOrdersForSymbol: context.hasBlockingOpenOrdersForSymbol,
    isVolatilityProtectionEnabledForSymbol: context.isVolatilityProtectionEnabledForSymbol,
  })
}

export { createAggressiveStopOperations,
  createConservativeEngineRuntimeOperations,
  createShutdownSafetyOperations }