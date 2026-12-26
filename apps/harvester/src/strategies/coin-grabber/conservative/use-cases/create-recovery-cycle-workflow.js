import { compareDecimal, toResult } from "@coinzilla/utils"
import { StrategyId } from "../../../../shared/domain/strategy-ids.js"
import { assertTerminalRecoverySellOrder } from "../domain/assert-terminal-recovery-sell-order.js"
import { evaluateRecoveryCompletion } from "../domain/recovery-completion.js"
import {
  createPortfolioLogSummary,
  createPortfolioStatsLogSummary,
  createPositionLogSummary,
  createRecoveryLedgerLogSummary,
} from "../../../../application/logging/trading-state-log-summary.js"

function createRecoveryCompletionInput({ position, recoveryLedger, keepQuantity, minProfit, inventoryDisposition }) {
  return {
    sellOrderFullyFilled: true,
    spent: position.spent.amount,
    netSellProceeds: recoveryLedger.netSellProceeds,
    activeQuantity: position.baseQuantity.amount,
    keepQuantity,
    minProfit,
    ...(inventoryDisposition === undefined ? {} : { inventoryDisposition }),
  }
}

function stageRecoveryCycleState({ state, marketId, position, recoveryLedger, completion, minProfit }) {
  let nextPortfolio = state.portfolio
  if (compareDecimal({ left: completion.freeQuantity, 
    right: "0" }) > 0) {
    nextPortfolio = nextPortfolio.allocateFreeQuantity({
      marketId,
      strategyId: StrategyId.COIN_GRABBER,
      quantity: completion.freeQuantity,
    })
  }
  nextPortfolio = nextPortfolio.resetRecoveryBasis({ marketId, 
    strategyId: StrategyId.COIN_GRABBER })
  const resetLedger = recoveryLedger.resetCycle({ minProfit, 
    spent: position.spent })
  const nextRecoveryLedgers = new Map(state.recoveryLedgers)
  nextRecoveryLedgers.set(marketId, resetLedger)
  const nextPosition = nextPortfolio.getPosition({
    marketId,
    strategyId: StrategyId.COIN_GRABBER,
  })
  return {
    previousPortfolio: state.portfolio,
    previousLedger: recoveryLedger,
    nextPortfolio,
    nextRecoveryLedgers,
    nextPosition,
  }
}

async function persistRecoveryCycleOutcome({
  callback,
  marketId,
  recoveryLedger,
  position,
  sellOrder,
  completion,
  minProfit,
}) {
  if (!callback) {
    return undefined
  }
  const durableResult = await callback({
    marketId,
    recoveryLedger,
    position,
    sellOrder,
    completion,
    minProfit,
    ...(completion.eligible ? { inventoryDisposition: completion.dust ?? null } : {}),
  })
  if (durableResult?.ok !== true || durableResult.data?.durable !== true) {
    return toResult({
      errors: durableResult?.errors?.length
        ? durableResult.errors
        : [new Error(completion.eligible
          ? "Recovery-cycle completion fact did not confirm durable commitment"
          : "Recovery-cycle non-completion fact did not confirm durable commitment")],
    })
  }
  return undefined
}

function logRecoveryCycleCompleted({ logger, marketId, recoveryLedger, completion, staged }) {
  logger.debug?.({
    message: "Recovery cycle completed",
    marketId,
    symbol: recoveryLedger.market.symbol,
    completion,
    previousPosition: createPositionLogSummary({
      position: staged.previousPortfolio.getPosition({
        marketId,
        strategyId: StrategyId.COIN_GRABBER,
      }),
    }),
    nextPosition: createPositionLogSummary({ position: staged.nextPosition }),
    previousRecoveryLedger: createRecoveryLedgerLogSummary({ recoveryLedger: staged.previousLedger }),
    nextRecoveryLedger: createRecoveryLedgerLogSummary({ recoveryLedger: staged.nextRecoveryLedgers.get(marketId) }),
  })

}

function logRecoveryCycleStats({ logger, position, nextPosition }) {
  const portfolioStatsChanged = [
    [position.baseQuantity.amount, nextPosition.baseQuantity.amount],
    [position.freeBaseQuantity.amount, nextPosition.freeBaseQuantity.amount],
    [position.totalBaseQuantity.amount, nextPosition.totalBaseQuantity.amount],
    [position.spent.amount, nextPosition.spent.amount],
    [position.quoteNetCashFlow.amount, nextPosition.quoteNetCashFlow.amount],
  ].some(([previous, next]) => compareDecimal({ left: previous, 
    right: next }) !== 0)
  if (portfolioStatsChanged) {
    const portfolioStats = createPortfolioStatsLogSummary({ position: nextPosition })
    if (portfolioStats) {
      logger.info?.(portfolioStats)
    }
  }
}

function logRecoveryCycleNotCompleted({ logger, marketId, recoveryLedger, position, completion }) {
  logger.debug?.({
    message: "recovery cycle not completed",
    marketId,
    symbol: recoveryLedger.market.symbol,
    completion,
    unchangedPosition: createPositionLogSummary({ position }),
    unchangedRecoveryLedger: createRecoveryLedgerLogSummary({ recoveryLedger }),
  })
}

function logRecoveryCompletionFailure({ logger, state, marketId, error, recoveryLedger }) {
  logger.error?.({
    message: "recovery completion evaluation failed",
    marketId,
    errorName: error?.name,
    errorMessage: error?.message ?? String(error),
    errorStack: error?.stack,
    unchangedPortfolio: createPortfolioLogSummary({ portfolio: state.portfolio, 
      marketId }),
    unchangedRecoveryLedger: createRecoveryLedgerLogSummary({ recoveryLedger }),
  })
}

function evaluatePortfolioRecoveryCompletion({
  logger,
  marketId,
  position,
  recoveryLedger,
  keepQuantity,
  minProfit,
  inventoryDisposition,
}) {
  const completionInput = createRecoveryCompletionInput({
    position,
    recoveryLedger,
    keepQuantity,
    minProfit,
    inventoryDisposition,
  })
  logger.debug?.({
    message: "recovery completion evaluation input",
    marketId,
    symbol: recoveryLedger.market.symbol,
    completionInput,
    position: createPositionLogSummary({ position }),
    recoveryLedger: createRecoveryLedgerLogSummary({ recoveryLedger }),
  })
  const evaluatedCompletion = evaluateRecoveryCompletion(completionInput)
  return Object.freeze({
    ...evaluatedCompletion,
    activeQuantity: completionInput.activeQuantity,
    keepQuantity: completionInput.keepQuantity,
    minProfit: completionInput.minProfit,
  })
}

async function completeEligibleRecoveryCycle({
  state,
  marketId,
  position,
  recoveryLedger,
  sellOrder,
  completion,
  minProfit,
  logger,
  onOperationalStateRecoveryCycleCompleted,
  onRecoveryCycleCompleted,
}) {
  const staged = stageRecoveryCycleState({
    state,
    marketId,
    position,
    recoveryLedger,
    completion,
    minProfit,
  })
  const durableFailure = await persistRecoveryCycleOutcome({
    callback: onOperationalStateRecoveryCycleCompleted,
    marketId,
    recoveryLedger,
    position,
    sellOrder,
    completion,
    minProfit,
  })
  if (durableFailure) {
    return durableFailure
  }
  logRecoveryCycleCompleted({ logger, 
    marketId, 
    recoveryLedger, 
    completion, 
    staged })
  state.portfolio = staged.nextPortfolio
  state.recoveryLedgers = staged.nextRecoveryLedgers
  await publishRecoveryCycleCompleted({
    callback: onRecoveryCycleCompleted,
    logger,
    marketId,
    sellOrder,
    completion,
    minProfit,
  })
  logRecoveryCycleStats({ logger, 
    position, 
    nextPosition: staged.nextPosition })
  return undefined
}

function createRecoveryCyclePublicationDiagnostic({ marketId, sellOrder, errors, error } = {}) {
  return {
    message: "Recovery cycle completion event publication failed",
    code: "RECOVERY_CYCLE_COMPLETION_PUBLICATION_FAILED",
    symbol: sellOrder?.market?.symbol,
    marketId,
    ...(errors === undefined ? {} : {
      errors: errors.map((item) => ({
        name: item?.name,
        message: item?.message ?? String(item),
      })),
    }),
    ...(error === undefined ? {} : {
      error: {
        name: error?.name,
        message: error?.message ?? String(error),
      },
    }),
  }
}

function logRecoveryCyclePublicationFailure({ logger, marketId, sellOrder, errors, error } = {}) {
  logger?.warn?.(createRecoveryCyclePublicationDiagnostic({
    marketId,
    sellOrder,
    errors,
    error,
  }))
}

async function publishRecoveryCycleCompleted({
  callback,
  logger,
  marketId,
  sellOrder,
  completion,
  minProfit,
} = {}) {
  if (typeof callback !== "function") {
    return
  }
  try {
    const result = await callback({
      marketId,
      sellOrder,
      completion,
      minProfit,
    })
    if (result?.ok === false) {
      logRecoveryCyclePublicationFailure({
        logger,
        marketId,
        sellOrder,
        errors: result.errors ?? [],
      })
    }
  } catch (error) {
    logRecoveryCyclePublicationFailure({
      logger,
      marketId,
      sellOrder,
      error,
    })
  }
}

async function recordIneligibleRecoveryCycle({
  marketId,
  position,
  recoveryLedger,
  sellOrder,
  completion,
  minProfit,
  logger,
  onOperationalStateRecoveryCycleNotCompleted,
}) {
  const durableFailure = await persistRecoveryCycleOutcome({
    callback: onOperationalStateRecoveryCycleNotCompleted,
    marketId,
    recoveryLedger,
    position,
    sellOrder,
    completion,
    minProfit,
  })
  if (durableFailure) {
    return durableFailure
  }
  logRecoveryCycleNotCompleted({ logger, 
    marketId, 
    recoveryLedger, 
    position, 
    completion })
  return undefined
}

async function recordRecoveryCycleEvaluation({
  state,
  marketId,
  position,
  recoveryLedger,
  sellOrder,
  completion,
  minProfit,
  logger,
  onOperationalStateRecoveryCycleCompleted,
  onOperationalStateRecoveryCycleNotCompleted,
  onRecoveryCycleCompleted,
}) {
  if (completion.eligible) {
    return completeEligibleRecoveryCycle({
      state,
      marketId,
      position,
      recoveryLedger,
      sellOrder,
      completion,
      minProfit,
      logger,
      onOperationalStateRecoveryCycleCompleted,
      onRecoveryCycleCompleted,
    })
  }
  return recordIneligibleRecoveryCycle({
    marketId,
    position,
    recoveryLedger,
    sellOrder,
    completion,
    minProfit,
    logger,
    onOperationalStateRecoveryCycleNotCompleted,
  })
}

async function runCompleteRecoveryCycle(input = {}) {
  const { state, marketId } = input
  const recoveryLedger = state.recoveryLedgers.get(marketId)
  const position = state.portfolio.getPosition({
    marketId,
    strategyId: StrategyId.COIN_GRABBER,
  })
  if (!recoveryLedger || !position) {
    return toResult({ error: new Error("Cannot complete a recovery cycle without an active Position and RecoveryLedger") })
  }
  try {
    assertTerminalRecoverySellOrder({ sellOrder: input.sellOrder,
      marketId })
    const completion = evaluatePortfolioRecoveryCompletion({
      logger: input.logger,
      marketId,
      position,
      recoveryLedger,
      keepQuantity: input.keepQuantity,
      minProfit: input.minProfit,
      inventoryDisposition: input.inventoryDisposition,
    })
    const failure = await recordRecoveryCycleEvaluation({
      ...input,
      position,
      recoveryLedger,
      completion,
    })
    return failure ?? toResult({ data: completion })
  } catch (error) {
    logRecoveryCompletionFailure({ logger: input.logger,
      state,
      marketId,
      error,
      recoveryLedger })
    return toResult({ error })
  }
}

/**
 * Create the in-memory Portfolio and RecoveryLedger workflow used by Harvester.
 *
 * Owns serialized canonical-fill accounting and atomic recovery-cycle completion.
 * Bootstrap composes this stateful workflow with broker and process lifecycle
 * resources; the domain transitions remain in Portfolio and RecoveryLedger.
 *
 * @param {object} options
 * @param {Function} options.evaluateStrategy Strategy evaluator used by market-price processing.
 * @param {object} options.logger Structured logger used for workflow diagnostics.
 * @param {Portfolio} [options.initialPortfolio] Initial immutable portfolio.
 * @param {Map<string, object>} [options.initialRecoveryLedgers] Initial market recovery ledgers.
 * @param {Function} [options.createPortfolioCapabilities] Bootstrap-composed strategy capability factory.
 * @returns {object} Shared Portfolio operations combined with injected strategy capabilities.
 */

function createRecoveryCycleOperation({
  state,
  enqueueTransition,
  logger,
  onOperationalStateRecoveryCycleCompleted,
  onOperationalStateRecoveryCycleNotCompleted,
  onRecoveryCycleCompleted,
} = {}) {
  return (input = {}) => enqueueTransition(() => runCompleteRecoveryCycle({
    ...input,
    state,
    logger,
    onOperationalStateRecoveryCycleCompleted,
    onOperationalStateRecoveryCycleNotCompleted,
    onRecoveryCycleCompleted,
  }))
}


export function createRecoveryCycleWorkflow({
  state,
  enqueueTransition,
  logger,
  onOperationalStateRecoveryCycleCompleted,
  onOperationalStateRecoveryCycleNotCompleted,
  onRecoveryCycleCompleted,
} = {}) {
  if (!state || typeof state !== "object") {
    throw new TypeError("Conservative recovery-cycle workflow requires account state")
  }
  if (typeof enqueueTransition !== "function") {
    throw new TypeError("Conservative recovery-cycle workflow requires the account transition queue")
  }
  return {
    completeRecoveryCycle: createRecoveryCycleOperation({
      state,
      enqueueTransition,
      logger,
      onOperationalStateRecoveryCycleCompleted,
      onOperationalStateRecoveryCycleNotCompleted,
      onRecoveryCycleCompleted,
    }),
  }
}
