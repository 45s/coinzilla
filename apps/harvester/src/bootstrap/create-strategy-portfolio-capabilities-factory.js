import { defaultLogger } from "@coinzilla/utils"
import { StrategyId } from "../shared/domain/strategy-ids.js"
import { createStrategyLogger } from "../application/logging/create-strategy-logger.js"
import { createPortfolioCapabilities as createAggressivePortfolioCapabilities } from "../strategies/coin-grabber/aggressive/index.js"
import { createPortfolioCapabilities as createConservativePortfolioCapabilities } from "../strategies/coin-grabber/conservative/index.js"

export function createStrategyPortfolioCapabilitiesFactory({ startup, onRecoveryCycleCompleted } = {}) {
  return ({
    state,
    enqueueTransition,
    collectThirdAssetCommissions,
    captureThirdAssetCommissionBaselines,
    evaluateStrategy,
    logger,
    onOperationalStateExecutionFill,
  }) => {
    const aggressiveLogger = createStrategyLogger({
      logger: startup?.logger ?? defaultLogger,
      strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
    })
    return {
      ...createConservativePortfolioCapabilities({
        state,
        enqueueTransition,
        collectThirdAssetCommissions,
        captureThirdAssetCommissionBaselines,
        evaluateStrategy,
        logger,
        onCommissionAsset: startup.onCommissionAsset,
        onOperationalStateExecutionFill,
        onOperationalStateRecoveryCycleCompleted: startup.onOperationalStateRecoveryCycleCompleted,
        onOperationalStateRecoveryCycleNotCompleted: startup.onOperationalStateRecoveryCycleNotCompleted,
        onRecoveryCycleCompleted,
      }),
      ...createAggressivePortfolioCapabilities({
        state,
        enqueueTransition,
        collectThirdAssetCommissions,
        captureThirdAssetCommissionBaselines,
        logger: aggressiveLogger,
        onCommissionAsset: startup.onCommissionAsset,
      }),
    }
  }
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
