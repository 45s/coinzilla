import { toResult } from "@coinzilla/utils"
import { StrategyId } from "../../domain/strategies/strategy-ids.js"
import { createStrategyLogger } from "../../application/logging/create-strategy-logger.js"
import { createPortfolioWorkflow } from "../../use-cases/create-portfolio-workflow.js"
import { createRecoverySellerAccountingWorkflow } from "../../use-cases/strategies/recovery-seller/create-accounting-workflow.js"
import { createRecoverySellerRuntimeDispatch } from "../create-recovery-seller-runtime-dispatch.js"
import { createAccountRuntimeRegistry } from "../../application/providers/account-runtime-registry.js"
import { resolveBinanceProviderIdentity } from "../../domain/provider-identity.js"
import {
  assertRecoverySellerEvaluatorConfigured,
  assertRecoverySellerRuntimeAcceptance,
} from "../harvester-runtime-setup.js"

const RECOVERY_SELLER_RUNTIME_ACCEPTANCE_COMPLETE = true

function configureRecoverySellerRuntimeDispatch({
  startup,
  context,
  recoverySellerWorkflow,
} = {}) {
  if (Object.keys(startup.legacyPositionReducerPairs ?? {}).length === 0) {
    return
  }
  assertRecoverySellerRuntimeAcceptance({
    legacyPositionReducerPairs: startup.legacyPositionReducerPairs,
    acceptanceComplete: RECOVERY_SELLER_RUNTIME_ACCEPTANCE_COMPLETE,
  })
  startup.evaluateRecoverySellerTransition ??= createRecoverySellerRuntimeDispatch({
    recoverySellerWorkflow,
    recoverySellerStopWorkflow: startup.recoverySellerStopWorkflow,
    legacyPositionReducerPairs: startup.legacyPositionReducerPairs,
    getRecoverySellerMarketMetadata: context.getRecoverySellerMarketMetadata,
    getAccountSnapshot: context.getAccountSnapshot,
    getPortfolio: context.getPortfolio,
    logger: startup.logger,
  })
  assertRecoverySellerEvaluatorConfigured({
    legacyPositionReducerPairs: startup.legacyPositionReducerPairs,
    evaluateRecoverySellerTransition: startup.evaluateRecoverySellerTransition,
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
  const recoverySellerWorkflow = createRecoverySellerAccountingWorkflow({
    sharedState: accountRuntime.state,
    onOperationalStateExecutionFill: startup.onOperationalStateExecutionFill,
    onOperationalStateRecoverySellerMixedSellReconciled: startup.onOperationalStateRecoverySellerMixedSellReconciled,
  })
  const context = {
    accountRuntime,
    accountRuntimeRegistry,
    recoverySellerWorkflow,
    recoverySellerMarketMetadata: new Map(),
    getRecoverySellerMarketMetadata: ({ symbol } = {}) => context.recoverySellerMarketMetadata.get(symbol),
    getAdditionalTrackedBaseQuantity: (...args) => recoverySellerWorkflow.getAdditionalTrackedBaseQuantity(...args),
    getAdditionalTrackedQuoteCashFlow: () => recoverySellerWorkflow.getAdditionalTrackedQuoteCashFlow(),
    portfolioWorkflow: createPortfolioWorkflow({
      sharedState: accountRuntime.state,
      evaluateStrategy: startup.evaluateStrategy,
      logger: createStrategyLogger({
        logger: startup.logger,
        strategyId: StrategyId.COIN_GRABBER,
      }),
      onCommissionAsset: startup.onCommissionAsset,
      onOperationalStateExecutionFill: startup.onOperationalStateExecutionFill,
      onOperationalStateRecoveryCycleCompleted: startup.onOperationalStateRecoveryCycleCompleted,
      onOperationalStateRecoveryCycleNotCompleted: startup.onOperationalStateRecoveryCycleNotCompleted,
    }),
    recoveredState: accountRuntime.state,
    marketMetadata: accountRuntime.marketMetadata,
  }
  attachPortfolioWorkflowApi({ context })
  context.getMarketMetadata = ({ symbol } = {}) => context.marketMetadata.get(symbol)
  context.getAccountSnapshot = () => startup.accountSnapshotManagerRef.current?.getAccountSnapshot()
  configureRecoverySellerRuntimeDispatch({
    startup,
    context,
    recoverySellerWorkflow,
  })
  return context
}
