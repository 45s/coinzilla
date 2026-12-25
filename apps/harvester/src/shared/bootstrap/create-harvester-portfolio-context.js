import { toResult } from "@coinzilla/utils"
import { StrategyId } from "../domain/strategy-ids.js"
import { createStrategyLogger } from "../../application/logging/create-strategy-logger.js"
import { createPortfolioWorkflow } from "../../use-cases/create-portfolio-workflow.js"
import {
  assertStrategyPortfolioCapabilities,
  createStrategyPortfolioCapabilitiesFactory,
} from "./create-strategy-portfolio-capabilities-factory.js"
import {
  createLegacyPositionReducerAccountingWorkflow,
  createLegacyPositionReducerRuntimeDispatch,
  createLprOrderTraceLogger,
} from "../../strategies/legacy-position-reducer/index.js"
import { createAccountRuntimeRegistry } from "../../application/providers/account-runtime-registry.js"
import { resolveBinanceProviderIdentity } from "../../bootstrap/providers/resolve-binance-provider-identity.js"
import {
  assertLegacyPositionReducerEvaluatorConfigured,
  assertLegacyPositionReducerRuntimeAcceptance,
} from "../../bootstrap/harvester-runtime-setup.js"

const LEGACY_POSITION_REDUCER_RUNTIME_ACCEPTANCE_COMPLETE = true

function configureLegacyPositionReducerRuntimeDispatch({
  startup,
  context,
  legacyPositionReducerWorkflow,
} = {}) {
  if (Object.keys(startup.legacyPositionReducerPairs ?? {}).length === 0) {
    return
  }
  assertLegacyPositionReducerRuntimeAcceptance({
    legacyPositionReducerPairs: startup.legacyPositionReducerPairs,
    acceptanceComplete: LEGACY_POSITION_REDUCER_RUNTIME_ACCEPTANCE_COMPLETE,
  })
  startup.evaluateLegacyPositionReducerTransition ??= createLegacyPositionReducerRuntimeDispatch({
    legacyPositionReducerWorkflow,
    legacyPositionReducerStopWorkflow: startup.legacyPositionReducerStopWorkflow,
    legacyPositionReducerPairs: startup.legacyPositionReducerPairs,
    getLegacyPositionReducerMarketMetadata: context.getLegacyPositionReducerMarketMetadata,
    getAccountSnapshot: context.getAccountSnapshot,
    getPortfolio: context.getPortfolio,
    logger: startup.legacyPositionReducerLogger ?? startup.logger,
  })
  assertLegacyPositionReducerEvaluatorConfigured({
    legacyPositionReducerPairs: startup.legacyPositionReducerPairs,
    evaluateLegacyPositionReducerTransition: startup.evaluateLegacyPositionReducerTransition,
  })
}

function callPortfolioWorkflowCapability({ context, capability, arguments_ = [] } = {}) {
  const operation = context.portfolioWorkflow?.[capability]
  if (typeof operation !== "function") {
    const available = Object.keys(context.portfolioWorkflow ?? {}).sort().join(", ") || "none"
    throw new TypeError(
      `Harvester Portfolio capability "${capability}" is unavailable; composed operations: ${available}`,
    )
  }
  return operation(...arguments_)
}

function attachPortfolioWorkflowApi({ context } = {}) {
  context.processMarketPrice = (...args) => context.portfolioWorkflow.processMarketPrice(...args)
  context.processMarketBook = () => toResult({ data: {
    skipped: true,
    reason: "TRADING_ENGINE_NOT_READY",
  } })
  context.updatePortfolio = (...args) => context.portfolioWorkflow.updatePortfolio(...args)
  context.updateTradingAccounting = (...args) => context.portfolioWorkflow.updateTradingAccounting(...args)
  context.updateAggressiveTradingAccounting = (...args) =>
    context.portfolioWorkflow.updateAggressiveTradingAccounting(...args)
  context.getPortfolio = (...args) => context.portfolioWorkflow.getPortfolio(...args)
  context.getRecoveryLedger = (...args) =>
    callPortfolioWorkflowCapability({
      context,
      capability: "getRecoveryLedger",
      arguments_: args,
    })
  context.getAggressiveInventoryBasisLedger = (...args) =>
    context.portfolioWorkflow.getAggressiveInventoryBasisLedger(...args)
  context.getAggressiveGridState = (...args) =>
    context.portfolioWorkflow.getAggressiveGridState(...args)
  context.transitionAggressiveGridState = (...args) =>
    context.portfolioWorkflow.transitionAggressiveGridState(...args)
  context.reconcileAggressiveGridBuyOrderTerminal = (...args) =>
    context.portfolioWorkflow.reconcileAggressiveGridBuyOrderTerminal(...args)
  context.reconcileAggressiveGridSellOrderTerminal = (...args) =>
    context.portfolioWorkflow.reconcileAggressiveGridSellOrderTerminal(...args)
  context.completeRecoveryCycle = (...args) => context.portfolioWorkflow.completeRecoveryCycle(...args)
}

function configureLegacyPositionReducerDiagnosticLogger({
  startup,
  strategyMetadataById,
} = {}) {
  const promoteLprSellOrderTraceToWarn = startup.env?.DEBUG_LPR_SELL_ORDER === "enabled"
  startup.promoteLprSellOrderTraceToWarn = promoteLprSellOrderTraceToWarn
  const strategyLogger = createStrategyLogger({
    logger: startup.logger,
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    strategyMetadataById,
  })
  startup.legacyPositionReducerLogger = createLprOrderTraceLogger({
    logger: strategyLogger,
    enabled: promoteLprSellOrderTraceToWarn,
  })
  startup.legacyPositionReducerLogger?.debug?.({
    message: "LPR_ORDER_TRACE diagnostics.configuration",
    stage: "STARTUP",
    outcome: promoteLprSellOrderTraceToWarn ? "ENABLED" : "DISABLED",
  })
}

export function createHarvesterPortfolioContext({
  startup,
  strategyMetadataById,
} = {}) {
  configureLegacyPositionReducerDiagnosticLogger({
    startup,
    strategyMetadataById,
  })
  const providerIdentity = startup.providerIdentity ?? resolveBinanceProviderIdentity({
    tradingMode: startup.tradingMode,
    providerInstanceId: startup.env.BINANCE_PROVIDER_INSTANCE_ID,
    accountId: startup.env.BINANCE_ACCOUNT_ID,
  })
  const accountRuntimeRegistry = createAccountRuntimeRegistry({
    providers: [{
      ...providerIdentity,
      environment: startup.tradingMode,
    }],
  })
  const accountRuntime = accountRuntimeRegistry.get(providerIdentity.providerInstanceId)
  const legacyPositionReducerWorkflow = createLegacyPositionReducerAccountingWorkflow({
    sharedState: accountRuntime.state,
    onOperationalStateExecutionFill: startup.onOperationalStateExecutionFill,
    onOperationalStateLegacyPositionReducerMixedSellReconciled: startup.onOperationalStateLegacyPositionReducerMixedSellReconciled,
  })
  const context = {
    accountRuntime,
    accountRuntimeRegistry,
    legacyPositionReducerWorkflow,
    legacyPositionReducerMarketMetadata: new Map(),
    getLegacyPositionReducerMarketMetadata: ({ symbol } = {}) => context.legacyPositionReducerMarketMetadata.get(symbol),
    getAdditionalTrackedBaseQuantity: (...args) => legacyPositionReducerWorkflow.getAdditionalTrackedBaseQuantity(...args),
    getAdditionalTrackedQuoteCashFlow: () => legacyPositionReducerWorkflow.getAdditionalTrackedQuoteCashFlow(),
    portfolioWorkflow: createPortfolioWorkflow({
      sharedState: accountRuntime.state,
      evaluateStrategy: startup.evaluateStrategy,
      logger: createStrategyLogger({
        logger: startup.logger,
        strategyId: StrategyId.COIN_GRABBER,
        strategyMetadataById,
      }),
      createPortfolioCapabilities: createStrategyPortfolioCapabilitiesFactory({ startup }),
      onCommissionAsset: startup.onCommissionAsset,
      onOperationalStateExecutionFill: startup.onOperationalStateExecutionFill,
      onOperationalStateRecoveryCycleCompleted: startup.onOperationalStateRecoveryCycleCompleted,
      onOperationalStateRecoveryCycleNotCompleted: startup.onOperationalStateRecoveryCycleNotCompleted,
    }),
    recoveredState: accountRuntime.state,
    marketMetadata: accountRuntime.marketMetadata,
  }
  assertStrategyPortfolioCapabilities({ portfolioWorkflow: context.portfolioWorkflow })
  attachPortfolioWorkflowApi({ context })
  context.getMarketMetadata = ({ symbol } = {}) => context.marketMetadata.get(symbol)
  context.getAccountSnapshot = () => startup.accountSnapshotManagerRef.current?.getAccountSnapshot()
  configureLegacyPositionReducerRuntimeDispatch({
    startup,
    context,
    legacyPositionReducerWorkflow,
  })
  return context
}
