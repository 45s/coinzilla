import { toResult } from "@coinzilla/utils"
import { StrategyId } from "../../domain/strategies/strategy-ids.js"
import { createStrategyLogger } from "../../application/logging/create-strategy-logger.js"
import { createPortfolioWorkflow } from "../../use-cases/create-portfolio-workflow.js"
import { createPortfolioCapabilities as createAggressivePortfolioCapabilities } from "../../use-cases/strategies/coin-grabber-aggressive/create-portfolio-capabilities.js"
import { createPortfolioCapabilities as createConservativePortfolioCapabilities } from "../../use-cases/strategies/coin-grabber-conservative/create-portfolio-capabilities.js"
import { createLegacyPositionReducerAccountingWorkflow } from "../../use-cases/strategies/recovery-seller/create-accounting-workflow.js"
import { createLegacyPositionReducerRuntimeDispatch } from "../create-legacy-position-reducer-runtime-dispatch.js"
import { createAccountRuntimeRegistry } from "../../application/providers/account-runtime-registry.js"
import { resolveBinanceProviderIdentity } from "../../domain/provider-identity.js"
import {
  assertLegacyPositionReducerEvaluatorConfigured,
  assertLegacyPositionReducerRuntimeAcceptance,
} from "../harvester-runtime-setup.js"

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
    logger: startup.logger,
  })
  assertLegacyPositionReducerEvaluatorConfigured({
    legacyPositionReducerPairs: startup.legacyPositionReducerPairs,
    evaluateLegacyPositionReducerTransition: startup.evaluateLegacyPositionReducerTransition,
  })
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
  context.getRecoveryLedger = (...args) => context.portfolioWorkflow.getRecoveryLedger(...args)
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

function createStrategyPortfolioCapabilitiesFactory({ startup } = {}) {
  return ({
    state,
    enqueueTransition,
    collectThirdAssetCommissions,
    captureThirdAssetCommissionBaselines,
    evaluateStrategy,
    logger,
    onOperationalStateExecutionFill,
    onOperationalStateRecoveryCycleCompleted,
    onOperationalStateRecoveryCycleNotCompleted,
  }) => ({
    ...createConservativePortfolioCapabilities({
      state,
      enqueueTransition,
      collectThirdAssetCommissions,
      captureThirdAssetCommissionBaselines,
      evaluateStrategy,
      logger,
      onCommissionAsset: startup.onCommissionAsset,
      onOperationalStateExecutionFill,
      onOperationalStateRecoveryCycleCompleted,
      onOperationalStateRecoveryCycleNotCompleted,
    }),
    ...createAggressivePortfolioCapabilities({
      state,
      enqueueTransition,
      collectThirdAssetCommissions,
      captureThirdAssetCommissionBaselines,
      logger,
      onCommissionAsset: startup.onCommissionAsset,
    }),
  })
}

function assertStrategyPortfolioCapabilities({ portfolioWorkflow } = {}) {
  const requiredCapabilities = [
    "getRecoveryLedger",
    "updateTradingAccounting",
    "completeRecoveryCycle",
    "updateAggressiveTradingAccounting",
    "getAggressiveInventoryBasisLedger",
    "getAggressiveGridState",
    "transitionAggressiveGridState",
    "reconcileAggressiveGridBuyOrderTerminal",
    "reconcileAggressiveGridSellOrderTerminal",
  ]
  const missingCapabilities = requiredCapabilities.filter(
    (capability) => typeof portfolioWorkflow?.[capability] !== "function",
  )
  if (missingCapabilities.length > 0) {
    throw new TypeError(
      `Harvester Portfolio composition is missing strategy capabilities: ${missingCapabilities.join(", ")}`,
    )
  }
}

export function createHarvesterPortfolioContext({ startup } = {}) {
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
