import { Portfolio } from "../../../../domain/portfolio/portfolio.js"
import { StrategyId } from "../../../../shared/domain/strategy-ids.js"
import {
  createPortfolioLogSummary,
  createRecoveryLedgerLogSummary,
} from "../../../../application/logging/trading-state-log-summary.js"
import { createTradingAccountingWorkflow } from "./create-trading-accounting-workflow.js"
import { assertConservativeAccountingProjection } from "./update-trading-accounting.js"
import { createRecoveryCycleWorkflow } from "./create-recovery-cycle-workflow.js"

function createConservativePortfolioState({ sharedState, initialRecoveryLedgers } = {}) {
  if (!sharedState || typeof sharedState !== "object" || !(sharedState.portfolio instanceof Portfolio)) {
    throw new TypeError("Conservative Portfolio state requires the shared account Portfolio")
  }
  if (initialRecoveryLedgers !== undefined && !(initialRecoveryLedgers instanceof Map)) {
    throw new TypeError("Conservative initialRecoveryLedgers must be a Map")
  }
  return {
    get portfolio() {
      return sharedState.portfolio
    },
    set portfolio(value) {
      sharedState.portfolio = value
    },
    recoveryLedgers: new Map(initialRecoveryLedgers ?? []),
  }
}

function evaluateStrategyWithPortfolioState({ state, evaluateStrategy, logger, input = {} }) {
  const marketId = input.marketMetadata?.market?.id
  const recoveryLedger = marketId ? state.recoveryLedgers.get(marketId) : undefined
  if (marketId) {
    assertConservativeAccountingProjection({
      portfolio: state.portfolio,
      recoveryLedger,
      marketId,
    })
  }
  logger.debug?.({
    message: "Strategy evaluation input",
    symbol: input.marketPrice?.symbol,
    marketPrice: input.marketPrice,
    lastBuyPrice: input.lastBuyPrice,
    activeOrders: input.activeOrders,
    pairConfig: input.pairConfig,
    settings: input.settings,
    portfolio: createPortfolioLogSummary({
      portfolio: state.portfolio,
      marketId,
      strategyId: StrategyId.COIN_GRABBER,
    }),
    recoveryLedger: createRecoveryLedgerLogSummary({ recoveryLedger }),
  })
  const decision = evaluateStrategy({
    ...input,
    recoveryLedger,
  })
  logger.debug?.({
    message: "Strategy evaluation result",
    symbol: input.marketPrice?.symbol,
    action: decision?.action,
    reason: decision?.reason,
    actions: decision?.actions,
    position: decision?.position,
    recoveryLedger: createRecoveryLedgerLogSummary({ recoveryLedger }),
  })
  return decision
}


/**
 * Compose Conservative Portfolio accounting and recovery-cycle capabilities.
 * The shared Portfolio workflow supplies account state and the serialized
 * transition queue; this strategy owns its accounting and recovery lifecycle.
 *
 * @param {object} options
 * @param {object} options.state Shared account Portfolio state.
 * @param {Function} options.enqueueTransition Account-wide serialized transition port.
 * @param {Function} options.evaluateStrategy Conservative strategy evaluator.
 * @returns {object} Conservative evaluation, accounting, and recovery operations.
 */
export function createPortfolioCapabilities({
  state,
  enqueueTransition,
  evaluateStrategy,
  collectThirdAssetCommissions,
  captureThirdAssetCommissionBaselines,
  logger,
  onCommissionAsset,
  onOperationalStateExecutionFill,
  onOperationalStateRecoveryCycleCompleted,
  onOperationalStateRecoveryCycleNotCompleted,
  onRecoveryCycleCompleted,
  initialRecoveryLedgers,
} = {}) {
  if (!state || typeof state !== "object") {
    throw new TypeError("Conservative Portfolio capabilities require shared account state")
  }
  const conservativeState = createConservativePortfolioState({
    sharedState: state,
    initialRecoveryLedgers,
  })
  if (typeof evaluateStrategy !== "function") {
    throw new TypeError("Conservative Portfolio capabilities require a strategy evaluator")
  }
  return {
    evaluateStrategy: (input = {}) => evaluateStrategyWithPortfolioState({
      state: conservativeState,
      evaluateStrategy,
      logger,
      input,
    }),
    getRecoveryLedger: ({ marketId } = {}) => conservativeState.recoveryLedgers.get(marketId),
    ...createTradingAccountingWorkflow({
      state: conservativeState,
      enqueueTransition,
      collectThirdAssetCommissions,
      captureThirdAssetCommissionBaselines,
      logger,
      onCommissionAsset,
      onOperationalStateExecutionFill,
    }),
    ...createRecoveryCycleWorkflow({
      state: conservativeState,
      enqueueTransition,
      logger,
      onOperationalStateRecoveryCycleCompleted,
      onOperationalStateRecoveryCycleNotCompleted,
      onRecoveryCycleCompleted,
    }),
  }
}
