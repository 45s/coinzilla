import { toResult } from "@coinzilla/utils"
import { createConservativeOperatorMarketSnapshotsGetter } from "./create-operator-market-snapshots.js"
import { createMarketEventOperations } from "./create-market-event-operations.js"
import { createOwnedOrderShutdownWorkflow } from "../../../../shared/application/create-owned-order-shutdown-workflow.js"
import { StrategyId } from "../../../../shared/domain/strategy-ids.js"


function createShutdownOperation({
  context,
  operation,
  reason,
  getScope,
  shouldInvalidate = () => true,
} = {}) {
  return (options = {}) => {
    if (shouldInvalidate(options)) {
      context.invalidateShutdownSafety({
        ...getScope(options),
        reason,
      })
    }
    return operation(options)
  }
}

function createResumeDeferredEvaluations({ context } = {}) {
  return () => context.runTransition({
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
        results.push({
          symbol,
          result,
        })
      }
      return toResult({
        data: {
          results,
        },
      })
    },
  })
}

function createOwnedOrderShutdownOperations({ context } = {}) {
  const dependencies = context.dependencies ?? {}
  return createOwnedOrderShutdownWorkflow({
    state: context.state,
    pairs: context.pairs ?? {},
    isStopping: dependencies.isStopping ?? (() => context.state?.shutdownBuyGate === true),
    cancelOwnedBuyOrdersForShutdown: context.cancelOwnedBuyOrdersForShutdown,
    reconcileOwnedOrders: context.reconcileOwnedOrders,
    runTransition: context.runTransition,
  })
}

function createLegacyPositionReducerShutdownCoverageOperations({ context } = {}) {
  context.getLegacyPositionReducerShutdownSymbols =
    context.dependencies?.getLegacyPositionReducerShutdownSymbols ?? (() => [])
  context.auditLegacyPositionReducerShutdownSellCoverage = (options = {}) => {
    const symbols = options.symbols ?? context.getLegacyPositionReducerShutdownSymbols()
    if (symbols.length === 0) {
      return toResult({
        data: {
          covered: true,
          symbols: [],
        },
      })
    }
    const audit = context.dependencies?.auditLegacyPositionReducerShutdownSellCoverage
    if (typeof audit !== "function") {
      return toResult({
        error: Object.assign(
          new Error("Configured LPR markets require a shutdown Recovery SELL coverage audit"),
          { code: "RECOVERY_SELL_COVERAGE_UNVERIFIED" },
        ),
      })
    }
    return audit({
      state: context.state,
      symbols,
      runTransition: context.runTransition,
      reconcileOwnedOrders: context.reconcileOwnedOrders,
    })
  }
}

function createOwnedOrderShutdownOperationAdapters({
  context,
  cancelOwnedBuysForShutdown,
  reconcileOwnedOrdersForShutdown,
} = {}) {
  const scopeBySymbol = (options) =>
    typeof options.symbol === "string" ? { symbol: options.symbol } : {}
  const scopeBySymbols = (options) =>
    Array.isArray(options.symbols) ? { symbols: options.symbols } : {}
  const scopeSymbolAsSymbols = (options) =>
    typeof options.symbol === "string" ? { symbols: [options.symbol] } : {}
  context.reconcileOwnedOrders = createShutdownOperation({
    context,
    operation: context.reconcileOwnedOrders,
    reason: "OWNED_ORDER_RECONCILIATION",
    getScope: (options) => ({
      ...scopeBySymbol(options),
      ...scopeBySymbols(options),
    }),
    shouldInvalidate: ({ strategyId } = {}) =>
      strategyId !== StrategyId.LEGACY_POSITION_REDUCER,
  })
  context.cancelOwnedBuyOrdersForShutdown = createShutdownOperation({
    context,
    operation: context.cancelOwnedBuyOrdersForShutdown,
    reason: "OWNED_BUY_CANCELLATION",
    getScope: scopeBySymbol,
  })
  context.reconcileRecoverySellsForShutdown = createShutdownOperation({
    context,
    operation: context.reconcileRecoverySellsForShutdown,
    reason: "RECOVERY_SELL_RECONCILIATION",
    getScope: scopeBySymbols,
  })
  context.cancelOwnedBuysForShutdown = createShutdownOperation({
    context,
    operation: cancelOwnedBuysForShutdown,
    reason: "ALL_OWNED_BUY_CANCELLATION",
    getScope: scopeSymbolAsSymbols,
  })
  context.reconcileOwnedOrdersForShutdown = createShutdownOperation({
    context,
    operation: reconcileOwnedOrdersForShutdown,
    reason: "ALL_OWNED_ORDER_RECONCILIATION",
    getScope: scopeSymbolAsSymbols,
  })
}

function createShutdownSafetyOperations({ context } = {}) {
  const ownedOrderShutdown = createOwnedOrderShutdownOperations({ context })
  const {
    cancelOwnedBuysForShutdown,
    reconcileOwnedOrdersForShutdown,
  } = ownedOrderShutdown
  createOwnedOrderShutdownOperationAdapters({
    context,
    cancelOwnedBuysForShutdown,
    reconcileOwnedOrdersForShutdown,
  })
  context.resumeDeferredEvaluations = createResumeDeferredEvaluations({ context })
  createLegacyPositionReducerShutdownCoverageOperations({ context })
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