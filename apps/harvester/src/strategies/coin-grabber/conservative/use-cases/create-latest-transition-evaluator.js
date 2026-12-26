import { toResult } from "@coinzilla/utils"
import { StrategyId } from "../../../../shared/domain/strategy-ids.js"
import { getPortfolioBalanceContext } from "../../../../use-cases/strategy-account-balance-context.js"
import { completeDustRecoveryIfNeeded } from "./complete-dust-recovery.js"
import { allocateEvaluationActions, logOrderAllocation } from "../../../../use-cases/strategy-order-commitments.js"
import { handleEvaluationFailure, submitConservativeTransition } from "./submit-transition.js"
import { publishStrategyDecision } from "../../../../use-cases/publish-strategy-decision.js"
import { getEvaluationGateResult } from "../../../../shared/application/get-strategy-evaluation-gate.js"

function createEvaluationInputs({
  dependencies,
  symbol,
  excludedActiveOrderClientId,
  referencePriceOverride,
  shutdownRecoveryOnly,
  marketPrice,
} = {}) {
  const { state, getCurrentMarketMetadata, getPortfolio, getRecoveryLedger, pairs, settings } = dependencies
  const metadata = getCurrentMarketMetadata({ symbol })
  const evaluationId = dependencies.nextEvaluationId()
  const portfolioBefore = getPortfolio()
  const recoveryLedgerBefore = getRecoveryLedger({ marketId: metadata.market.id })
  const activeOrdersBefore = state.registry.getActiveOrders({ marketId: metadata.market.id })
    .filter((order) => order.clientOrderId !== excludedActiveOrderClientId)
    .filter((order) => state.registry.getOwnership?.({
      clientOrderId: order.clientOrderId,
      brokerOrderId: order.brokerOrderId,
    })?.strategyId === StrategyId.COIN_GRABBER)
  const lastBuyPrice = shutdownRecoveryOnly
    ? (state.lastBuyPrices.get(symbol) ?? marketPrice.price)
    : referencePriceOverride ?? state.buyReferenceOverrides.get(symbol) ?? state.lastBuyPrices.get(symbol)
  return {
    symbol,
    marketPrice,
    metadata,
    evaluationId,
    portfolioBefore,
    recoveryLedgerBefore,
    activeOrdersBefore,
    lastBuyPrice,
    evaluationInput: {
      marketPrice,
      pairConfig: pairs[symbol],
      settings,
      portfolio: portfolioBefore,
      recoveryLedger: recoveryLedgerBefore,
      marketMetadata: metadata,
      activeOrders: activeOrdersBefore,
      lastBuyPrice,
    },
  }
}

function logEvaluationStarted({ dependencies, context } = {}) {
  const { logger, state, pairs } = dependencies
  const { evaluationId, symbol, marketPrice, lastBuyPrice, portfolioBefore, recoveryLedgerBefore, activeOrdersBefore } = context
  logger?.debug?.({
    message: "Harvester Conservative evaluation started",
    evaluationId,
    marketEventId: state.marketPriceEventIds.get(symbol) ?? null,
    symbol,
    marketPrice,
    lastBuyPrice: lastBuyPrice ?? null,
    buyReferenceOverride: state.buyReferenceOverrides.get(symbol) ?? null,
    lastAdjustmentPrice: state.lastAdjustmentPrices.get(symbol) ?? null,
    activeOrders: activeOrdersBefore.map((order) => order.value),
    portfolio: portfolioBefore.value,
    recoveryLedger: recoveryLedgerBefore?.value ?? null,
    pairConfig: pairs[symbol],
  })
}

function logEvaluationDecision({ dependencies, context } = {}) {
  const { logger, state } = dependencies
  const { evaluationId, symbol, decision, operatorPaused, operatorBuyPaused, operatorSuppressedActions, portfolioBefore, recoveryLedgerBefore } = context
  logger?.debug?.({
    message: "Harvester Conservative evaluation decided",
    evaluationId,
    marketEventId: state.marketPriceEventIds.get(symbol) ?? null,
    symbol,
    action: decision.action,
    reason: decision.reason,
    actions: decision.actions,
    operatorPaused,
    operatorBuyPaused,
    operatorSuppressedActions,
    position: decision.position,
    portfolio: portfolioBefore.value,
    recoveryLedger: recoveryLedgerBefore?.value ?? null,
  })
}

function prepareEvaluationContext({ dependencies, options } = {}) {
  const inputs = createEvaluationInputs({ dependencies,
    ...options })
  logEvaluationStarted({ dependencies,
    context: inputs })
  const decision = dependencies.strategyPolicy.evaluate(inputs.evaluationInput)
  const operatorPaused = dependencies.state.operatorPausedMarkets.has(inputs.symbol)
  const operatorBuyPaused = dependencies.state.operatorAllBuysPaused === true ||
    dependencies.state.operatorBuyPausedMarkets?.has(inputs.symbol) === true
  const suppressBuyActions = options.shutdownRecoveryOnly || operatorPaused || operatorBuyPaused
  const operatorSuppressedActions = suppressBuyActions
    ? decision.actions.filter((action) => action.side === "BUY")
    : []
  const effectiveActions = suppressBuyActions
    ? decision.actions.filter((action) => action.side === "SELL")
    : decision.actions
  const context = {
    ...inputs,
    decision,
    operatorPaused,
    operatorBuyPaused,
    operatorSuppressedActions,
    effectiveActions,
    preflightOnly: options.preflightOnly === true,
    shutdownRecoveryOnly: options.shutdownRecoveryOnly === true,
  }
  logEvaluationDecision({ dependencies,
    context })
  return context
}

function handleNoEffectiveActions({ dependencies, context } = {}) {
  const { logger } = dependencies
  const { preflightOnly, decision, evaluationId, symbol, activeOrdersBefore, operatorSuppressedActions, effectiveActions } = context
  if (effectiveActions.length !== 0) {return null}
  if (preflightOnly) {
    return toResult({ data: { preflightValid: false,
      reason: "NO_REPLACEMENT_ACTION" } })
  }
  logger?.debug?.({
    message: "Harvester Conservative evaluation submitted no orders",
    evaluationId,
    symbol,
    reason: decision.reason,
    activeOrders: activeOrdersBefore.map((order) => order.value),
  })
  return toResult({ data: { decision,
    submittedOrders: [],
    operatorSuppressedActions } })
}

function handleNoExecutableActions({ dependencies, context, allocation } = {}) {
  void dependencies
  const { preflightOnly, decision, operatorSuppressedActions } = context
  const { deferredActions, executableActions } = allocation
  if (executableActions.length !== 0) {return null}
  if (preflightOnly) {
    return toResult({ data: { preflightValid: false,
      reason: "NO_EXECUTABLE_REPLACEMENT" } })
  }
  return toResult({
    data: {
      decision,
      submittedOrders: [],
      deferredActions,
      operatorSuppressedActions,
      waitingForAvailableQuoteBalance: deferredActions.some(({ reason }) => reason === "INSUFFICIENT_QUOTE_BALANCE"),
      waitingForInvestmentLimit: deferredActions.some(({ reason }) => reason === "PAIR_INVESTMENT_LIMIT"),
    },
  })
}

async function prepareConservativeTransitionAllocation({ dependencies, context, excludedActiveOrderClientId } = {}) {
  const balances = getPortfolioBalanceContext({
    dependencies: {
      ...dependencies,
      strategyId: StrategyId.COIN_GRABBER,
    },
    context: {
      ...context,
      excludedActiveOrderClientId,
    },
  })
  const allocation = allocateEvaluationActions({
    dependencies,
    context,
    balances,
  })
  logOrderAllocation({
    dependencies,
    context,
    balances,
    allocation,
  })
  const noExecutableActions = handleNoExecutableActions({
    dependencies,
    context,
    allocation,
  })
  if (noExecutableActions) {
    const hasResidualSell = context.effectiveActions.some((action) => action.side === "SELL")
    if (!context.preflightOnly && hasResidualSell) {
      await publishStrategyDecision({
        dependencies,
        context,
        balances,
        allocation,
      })
    }
    return { result: noExecutableActions }
  }
  await publishStrategyDecision({
    dependencies,
    context,
    balances,
    allocation,
  })
  return {
    balances,
    allocation,
  }
}

async function executeConservativeLatestTransition({ dependencies, options, gate } = {}) {
  const {
    symbol,
    preflightOnly,
    excludedActiveOrderClientId,
    referencePriceOverride,
    shutdownRecoveryOnly,
  } = options
  const context = prepareEvaluationContext({
    dependencies,
    options: {
      symbol,
      preflightOnly,
      excludedActiveOrderClientId,
      referencePriceOverride,
      shutdownRecoveryOnly,
      marketPrice: gate.marketPrice,
    },
  })
  if (!context.preflightOnly && context.effectiveActions.length === 0 && context.decision.inventoryDisposition !== undefined) {
    await publishStrategyDecision({
      dependencies,
      context,
    })
  }
  const dustResult = await completeDustRecoveryIfNeeded({
    dependencies,
    context,
  })
  if (dustResult) {
    return dustResult
  }
  const noActions = handleNoEffectiveActions({
    dependencies,
    context,
  })
  if (noActions) {
    return noActions
  }
  const allocation = await prepareConservativeTransitionAllocation({
    dependencies,
    context,
    excludedActiveOrderClientId,
  })
  if (allocation.result) {
    return allocation.result
  }
  return submitConservativeTransition({
    dependencies,
    context,
    allocation: allocation.allocation,
    balances: allocation.balances,
  })
}

export function createConservativeLatestTransitionEvaluator(dependencies = {}) {
  return async function evaluateConservativeLatestTransition(options = {}) {
    const { symbol, shutdownRecoveryOnly = false } = options
    const gate = getEvaluationGateResult({
      dependencies,
      symbol,
      shutdownRecoveryOnly,
    })
    if (gate?.data || gate?.errors) {
      return gate
    }
    if (!dependencies.pairs?.[symbol]) {
      return toResult({
        data: {
          skipped: true,
          reason: "NO_CONSERVATIVE_EXECUTION_ROUTE",
        },
      })
    }
    try {
      return await executeConservativeLatestTransition({
        dependencies,
        options,
        gate,
      })
    } catch (error) {
      return handleEvaluationFailure({
        dependencies,
        symbol,
        error,
      })
    }
  }
}

