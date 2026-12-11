import { createPortfolioCapabilities as createAggressivePortfolioCapabilities } from "../../use-cases/strategies/coin-grabber-aggressive/create-portfolio-capabilities.js"
import { createPortfolioCapabilities as createConservativePortfolioCapabilities } from "../../use-cases/strategies/coin-grabber-conservative/create-portfolio-capabilities.js"

export function createStrategyPortfolioCapabilitiesFactory({ startup } = {}) {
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

export function assertStrategyPortfolioCapabilities({ portfolioWorkflow } = {}) {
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
