import { compareDecimal, toResult } from "@coinzilla/utils"
import { StrategyId } from "../domain/strategies/strategy-ids.js"
import { evaluateAggressiveStrategy } from "../domain/strategies/aggressive-strategy.js"
import { submitAggressiveGridBuyPlans } from "./submit-aggressive-grid-buy-plans.js"
import { submitAggressiveGridSellPlans } from "./submit-aggressive-grid-sell-plans.js"
import {
  captureAggressiveGridAnchor,
  enterAggressiveGridRecovery,
  reconcileAggressiveGridRuntimeState,
} from "../domain/strategies/aggressive/aggressive-grid-runtime-state.js"
import { getPortfolioBalanceContext } from "./strategy-account-balance-context.js"
import { completeDustRecoveryIfNeeded } from "./strategies/coin-grabber-conservative/complete-conservative-dust-recovery.js"
import {
  allocateEvaluationActions,
  logOrderAllocation,
} from "./strategy-order-commitments.js"
export { allocateStrategyOrderCommitments } from "./strategy-order-commitments.js"
import { handleEvaluationFailure, submitConservativeTransition } from "./strategies/coin-grabber-conservative/submit-conservative-transition.js"
import { publishStrategyDecision } from "./publish-strategy-decision.js"

function hasShutdownRecoveryBlocker({ state, symbol } = {}) {
  const marketBlockers = [
    state.durablePausedMarkets?.has(symbol) === true,
    state.operatorPausedMarkets?.has(symbol) === true,
    state.replacementIntents?.has(symbol) === true,
    state.trailingBuyRepriceIntents?.has(symbol) === true,
  ]
  return marketBlockers.some(Boolean) ||
    state.safetyHaltRequired === true ||
    state.accountingFailed === true ||
    state.requiresReconciliation === true
}

function hasPendingManagedCancellation({ state, symbol } = {}) {
  return [...(state.recoveryManagedCancellationClientOrderIds ?? [])].some((clientOrderId) =>
    state.registry.getOrder({ clientOrderId })?.market.symbol === symbol)
}

function canEvaluateShutdownRecoveryThroughManagedPause({ state, symbol, shutdownRecoveryOnly } = {}) {
  if (shutdownRecoveryOnly !== true ||
      state.recoveryManagedPausedMarkets?.has(symbol) !== true) {
    return false
  }
  return !hasShutdownRecoveryBlocker({
    state,
    symbol,
  }) && !hasPendingManagedCancellation({
    state,
    symbol,
  })
}

function getEvaluationGateResult({ dependencies, symbol, shutdownRecoveryOnly } = {}) {
  const { state, hasBlockingOpenOrdersForSymbol, isStopping, canTrade, isMarketPriceFresh } = dependencies
  if (state.shutdownBuyGate === true && !shutdownRecoveryOnly) {
    return toResult({
      data: {
        skipped: true,
        reason: "CONSERVATIVE_SHUTDOWN_BUY_GATE_ACTIVE",
      },
    })
  }
  const recoveryManagedPause = canEvaluateShutdownRecoveryThroughManagedPause({
    state,
    symbol,
    shutdownRecoveryOnly,
  })
  if (state.paused.has(symbol) && !recoveryManagedPause) {
    return toResult({ data: { skipped: true,
      reason: "PAIR_PAUSED" } })
  }
  if (hasBlockingOpenOrdersForSymbol({ symbol })) {
    state.deferredEvaluations.add(symbol)
    return toResult({ data: { skipped: true,
      reason: "UNOWNED_OPEN_ORDER" } })
  }
  if (shutdownRecoveryOnly && isStopping?.() !== true) {
    return toResult({ error: new Error("Shutdown recovery SELL evaluation requires the stopping state") })
  }
  if (!canTrade({ symbol }) && !shutdownRecoveryOnly) {
    state.deferredEvaluations.add(symbol)
    return toResult({ data: { skipped: true,
      reason: "TRADING_NOT_READY" } })
  }
  state.deferredEvaluations.delete(symbol)
  const marketPrice = state.prices.get(symbol)
  if (!marketPrice) {return toResult({ data: { skipped: true,
    reason: "NO_MARKET_PRICE" } })}
  if (!isMarketPriceFresh(marketPrice)) {
    return toResult({ data: { skipped: true,
      reason: "STALE_MARKET_PRICE" } })
  }
  return { marketPrice }
}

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
    dependencies,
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

function createConservativeLatestTransitionEvaluator(dependencies = {}) {
  return async function evaluateConservativeLatestTransition(options = {}) {
    const { symbol, shutdownRecoveryOnly = false } = options
    if (!dependencies.pairs?.[symbol]) {
      return toResult({
        data: {
          skipped: true,
          reason: "NO_CONSERVATIVE_EXECUTION_ROUTE",
        },
      })
    }
    const gate = getEvaluationGateResult({
      dependencies,
      symbol,
      shutdownRecoveryOnly,
    })
    if (gate?.data || gate?.errors) {
      return gate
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

function shouldEvaluateRecoverySellerTransition({
  dependencies,
  options,
} = {}) {
  return typeof dependencies.evaluateRecoverySellerTransition === "function" &&
    Object.hasOwn(dependencies.recoverySellerPairs ?? {}, options.symbol) &&
    options.preflightOnly !== true &&
    options.shutdownRecoveryOnly !== true
}

function logRecoverySellerEvaluationStarted({ logger, symbol } = {}) {
  logger?.debug?.({
    message: "Harvester Recovery Seller evaluation started",
    symbol,
  })
}

function logRecoverySellerEvaluationCompleted({ logger, symbol, result } = {}) {
  const decision = result.data?.decision
  logger?.debug?.({
    message: "Harvester Recovery Seller evaluation completed",
    symbol,
    outcome: decision?.outcome ?? (result.data?.skipped === true ? "SKIPPED" : "COMPLETED"),
    reasonCode: decision?.reasonCode,
    explanation: decision?.explanation,
  })
}

function logRecoverySellerEvaluationFailed({ logger, symbol, error } = {}) {
  logger?.error?.({
    message: "Harvester Recovery Seller evaluation failed",
    symbol,
    error,
  })
}

function combineStrategyTransitionResults({ conservativeResult, recoverySellerResult } = {}) {
  if (recoverySellerResult.data?.skipped === true) {
    return conservativeResult
  }
  if (conservativeResult?.ok !== true || conservativeResult.data?.skipped === true) {
    return recoverySellerResult
  }
  return toResult({
    data: {
      ...conservativeResult.data,
      recoverySeller: recoverySellerResult.data,
    },
  })
}

async function runRecoverySellerTransition({
  dependencies,
  options,
  logger,
} = {}) {
  return dependencies.evaluateRecoverySellerTransition({
    ...options,
    state: dependencies.state,
    hasBlockingOpenOrdersForSymbol: dependencies.hasBlockingOpenOrdersForSymbol,
    authorizeRecoverySellerAction: dependencies.authorizeRecoverySellerAction,
    recoverySellerPairs: dependencies.recoverySellerPairs,
    recoverySellerWorkflow: dependencies.recoverySellerWorkflow,
    recoverySellerStopWorkflow: dependencies.recoverySellerStopWorkflow,
    submitRecoverySellerOrder: dependencies.submitRecoverySellerOrder,
    getRecoverySellerMarketMetadata: dependencies.getRecoverySellerMarketMetadata,
    getPortfolio: dependencies.getPortfolio,
    getRecoveryLedger: dependencies.getRecoveryLedger,
    getCurrentMarketMetadata: dependencies.getCurrentMarketMetadata,
    getAccountSnapshot: dependencies.getAccountSnapshot,
    getAdditionalTrackedBaseQuantity: dependencies.getAdditionalTrackedBaseQuantity,
    getAdditionalTrackedQuoteCashFlow: dependencies.getAdditionalTrackedQuoteCashFlow,
    pause: dependencies.pause,
    eventPublisher: dependencies.eventPublisher,
    submit: dependencies.submit,
    canTrade: dependencies.canTrade,
    isStopping: dependencies.isStopping,
    isMarketPriceFresh: dependencies.isMarketPriceFresh,
    isMarketBookFresh: dependencies.isMarketBookFresh,
    logger,
  })
}

function handleRecoverySellerTransitionResult({
  conservativeResult,
  recoverySellerResult,
  logger,
  symbol,
} = {}) {
  if (recoverySellerResult?.ok !== true) {
    logRecoverySellerEvaluationFailed({
      logger,
      symbol,
      error: recoverySellerResult?.errors?.[0],
    })
    return recoverySellerResult
  }
  logRecoverySellerEvaluationCompleted({
    logger,
    symbol,
    result: recoverySellerResult,
  })
  return combineStrategyTransitionResults({
    conservativeResult,
    recoverySellerResult,
  })
}

function getAggressiveMarketRuleAmount({ tradingRules, type } = {}) {
  return tradingRules?.constraints?.find((constraint) =>
    constraint.type === type && constraint.status === "SUPPORTED")?.value?.amount
}

function createAggressiveMarketRules({ metadata } = {}) {
  const { tradingRules } = metadata
  return {
    priceTickSize: getAggressiveMarketRuleAmount({
      tradingRules,
      type: "PRICE_INCREMENT",
    }),
    quantityStepSize: getAggressiveMarketRuleAmount({
      tradingRules,
      type: "QUANTITY_INCREMENT",
    }),
    minQuantity: getAggressiveMarketRuleAmount({
      tradingRules,
      type: "MIN_QUANTITY",
    }),
    minNotional: getAggressiveMarketRuleAmount({
      tradingRules,
      type: "MIN_NOTIONAL",
    }),
  }
}

function getAggressiveOwnedActiveOrders({ state, marketId } = {}) {
  return state.registry.getActiveOrders({ marketId }).filter((order) =>
    state.registry.getOwnership?.({
      clientOrderId: order.clientOrderId,
      brokerOrderId: order.brokerOrderId,
    })?.strategyId === StrategyId.COIN_GRABBER_AGGRESSIVE)
}

function hasPositiveAggressiveQuantity(quantity = {}) {
  return compareDecimal({
    left: quantity.amount ?? "0",
    right: "0",
  }) > 0
}

function hasAggressiveActiveExposure({ dependencies, marketId } = {}) {
  const portfolio = dependencies.getPortfolio?.()
  if (typeof portfolio?.getPosition !== "function") {
    return true
  }
  const position = portfolio.getPosition({
    marketId,
    strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
  })
  if (hasPositiveAggressiveQuantity(position?.totalBaseQuantity ?? position?.baseQuantity)) {
    return true
  }
  const ledger = dependencies.getAggressiveInventoryBasisLedger?.({ marketId })
  if (ledger !== undefined &&
      (!Array.isArray(ledger.lots) ||
       ledger.lots.some((lot) => hasPositiveAggressiveQuantity({
         amount: lot.remainingBaseQuantity,
       })))) {
    return true
  }
  const getActiveOrders = dependencies.state.registry?.getActiveOrders
  if (typeof getActiveOrders !== "function") {
    return true
  }
  return getActiveOrders.call(dependencies.state.registry, { marketId }).length > 0
}

function canCaptureAggressiveGridAnchor({ gridState } = {}) {
  return gridState?.mode === "GRID" &&
    gridState.gridAnchorPrice === null &&
    gridState.reservationStateComplete === true &&
    gridState.buyReservations.length === 0 &&
    gridState.activeLots.length === 0
}

function createAggressiveGridAnchorTransition({ state, marketPrice } = {}) {
  if (state.mode !== "GRID" ||
      state.gridAnchorPrice !== null ||
      state.buyReservations.length > 0 ||
      state.activeLots.length > 0) {
    return state
  }
  const reconciledState = state.reservationStateComplete
    ? state
    : reconcileAggressiveGridRuntimeState({
      state,
      snapshot: {
        complete: true,
        buyReservations: [],
        activeLots: [],
      },
    })
  return captureAggressiveGridAnchor({
    state: reconciledState,
    gridAnchorPrice: marketPrice.price,
  })
}

async function initializeFreshAggressiveGridState({
  dependencies,
  marketId,
  pairConfig,
  marketPrice,
} = {}) {
  if (typeof dependencies.transitionAggressiveGridState !== "function" ||
      hasAggressiveActiveExposure({
        dependencies,
        marketId,
      })) {
    return undefined
  }
  return dependencies.transitionAggressiveGridState({
    marketId,
    gridDepth: pairConfig.gridDepth,
    transition: (state) => createAggressiveGridAnchorTransition({
      state,
      marketPrice,
    }),
  })
}

async function resolveAggressiveGridState({
  dependencies,
  marketId,
  pairConfig,
  marketPrice,
} = {}) {
  const gridState = dependencies.getAggressiveGridState?.({ marketId })
  if (!gridState) {
    return initializeFreshAggressiveGridState({
      dependencies,
      marketId,
      pairConfig,
      marketPrice,
    })
  }
  if (!canCaptureAggressiveGridAnchor({ gridState })) {
    return gridState
  }
  if (hasAggressiveActiveExposure({
    dependencies,
    marketId,
  })) {
    return undefined
  }
  return dependencies.transitionAggressiveGridState({
    marketId,
    gridDepth: pairConfig.gridDepth,
    transition: (state) => createAggressiveGridAnchorTransition({
      state,
      marketPrice,
    }),
  })
}

function createAggressiveEvaluationInput({
  dependencies,
  symbol,
  pairConfig,
  marketPrice,
  metadata,
  evaluationId,
  shutdownRecoveryOnly,
  gridState,
} = {}) {
  const marketId = metadata.market.id
  const activeOrders = getAggressiveOwnedActiveOrders({
    state: dependencies.state,
    marketId,
  })
  const activeSellOrders = activeOrders
    .filter((order) => order.side === "SELL")
    .map((order) => {
      const ownership = dependencies.state.registry.getOwnership?.({
        clientOrderId: order.clientOrderId,
        brokerOrderId: order.brokerOrderId,
      })
      return {
        purpose: ownership?.purpose,
        inventoryLotId: ownership?.inventoryLotId,
        remainingQuantity: order.remainingQuantity,
        limitPrice: order.limitPrice,
      }
    })
  return {
    strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
    evaluationId,
    symbol,
    marketId,
    marketPrice,
    pairConfig,
    settings: dependencies.settings,
    portfolio: dependencies.getPortfolio(),
    inventoryBasisLedger: dependencies.getAggressiveInventoryBasisLedger?.({ marketId }),
    marketMetadata: metadata,
    marketRules: createAggressiveMarketRules({ metadata }),
    feeRate: pairConfig.feeRate ?? dependencies.settings?.feeRate,
    gridState,
    currentMode: gridState?.mode,
    recoveryCycleCompleted: false,
    activeOrders,
    activeSellOrders,
    shutdownRecoveryOnly,
  }
}

function getAggressiveMarketMetadata({ dependencies, symbol } = {}) {
  const metadata = dependencies.getCurrentMarketMetadata({
    symbol,
  })
  if (!metadata?.market?.id) {
    throw new Error("GC-aggressive evaluation requires authoritative market metadata")
  }
  return metadata
}

function logAggressiveStrategyEvaluation({
  dependencies,
  evaluationInput,
  decision,
  evaluationId,
  symbol,
  marketId,
} = {}) {
  dependencies.logger?.debug?.({
    message: "Harvester GC-aggressive evaluation completed",
    evaluationId,
    symbol,
    marketId,
    action: decision?.action ?? null,
    blockers: decision?.blockers ?? [],
    gridMode: evaluationInput.gridState?.mode ?? null,
    gridStateComplete: evaluationInput.gridState?.reservationStateComplete === true,
    activeOrders: evaluationInput.activeOrders.map((order) => order.value ?? order),
  })
}

function resolveAggressiveGridSubmittedAction({ sellOrders, buyOrders } = {}) {
  if (buyOrders.length > 0) {
    return "BUY"
  }
  if (sellOrders.length > 0) {
    return "SELL"
  }
  return "NO_ACTION"
}

function combineAggressiveGridSubmissions({ sellSubmission, buySubmission } = {}) {
  const sellOrders = sellSubmission.data?.submittedOrders ?? []
  const buyOrders = buySubmission.data?.submittedOrders ?? []
  const executedDecision = {
    ...buySubmission.data.decision,
    action: resolveAggressiveGridSubmittedAction({
      sellOrders,
      buyOrders,
    }),
    actions: [
      ...(sellSubmission.data?.decision?.actions ?? []),
      ...(buySubmission.data?.decision?.actions ?? []),
    ],
  }
  return toResult({
    data: {
      decision: executedDecision,
      submittedOrders: [...sellOrders, ...buyOrders],
      deferred: buySubmission.data?.deferred === true,
    },
  })
}

async function submitAggressiveGridPlans({
  dependencies,
  decision,
  marketId,
  pairConfig,
  marketMetadata,
} = {}) {
  const sellSubmission = await submitAggressiveGridSellPlans({
    dependencies,
    decision,
    marketId,
    marketMetadata,
  })
  if (sellSubmission.ok !== true || sellSubmission.data?.deferred === true) {
    return sellSubmission
  }
  const buySubmission = await submitAggressiveGridBuyPlans({
    dependencies,
    decision,
    marketId,
    pairConfig,
    marketMetadata,
  })
  if (buySubmission.ok !== true) {
    return buySubmission
  }
  return combineAggressiveGridSubmissions({
    sellSubmission,
    buySubmission,
  })
}

function getAggressiveBuyAdmissionBlocker({
  dependencies,
  symbol,
  marketId,
  shutdownRecoveryOnly,
} = {}) {
  const { state } = dependencies
  if (dependencies.isAggressiveMarketStopped?.({ marketId }) === true) {
    return "AGGRESSIVE_STOP_BUY_ADMISSION_CLOSED"
  }
  if (shutdownRecoveryOnly === true || state.shutdownBuyGate === true) {
    return "AGGRESSIVE_SHUTDOWN_BUY_ADMISSION_CLOSED"
  }
  if (state.operatorAllBuysPaused === true ||
      state.operatorBuyPausedMarkets?.has(symbol) === true ||
      state.operatorPausedMarkets?.has(symbol) === true) {
    return "AGGRESSIVE_OPERATOR_BUY_ADMISSION_CLOSED"
  }
  return undefined
}

function suppressAggressiveBuyPlans({ decision, blocker } = {}) {
  if (!blocker || !decision.buyPlans?.length) {
    return decision
  }
  return Object.freeze({
    ...decision,
    buyPlans: Object.freeze([]),
    buyPlanSummary: Object.freeze({
      ...(decision.buyPlanSummary ?? {}),
      totalReservedQuote: "0",
    }),
    blockers: Object.freeze([...new Set([
      ...(decision.blockers ?? []),
      blocker,
    ])]),
  })
}

async function persistAggressiveRecoveryMode({
  dependencies,
  marketId,
  gridState,
} = {}) {
  if (gridState?.mode === "RECOVERY") {
    return gridState
  }
  if (!gridState || typeof dependencies.transitionAggressiveGridState !== "function") {
    throw new Error("GC recovery threshold crossed without an available account-scoped grid-state transition")
  }
  return dependencies.transitionAggressiveGridState({
    marketId,
    gridDepth: gridState.gridDepth,
    transition: (state) => enterAggressiveGridRecovery({ state }),
  })
}

async function evaluateAggressiveDecisionWithStickyRecovery({
  dependencies,
  evaluationInput,
  evaluate,
  gridState,
  marketId,
  input,
} = {}) {
  let decision = await evaluate(evaluationInput)
  if (decision?.mode !== "RECOVERY" || gridState?.mode === "RECOVERY") {
    return {
      decision,
      evaluationInput,
    }
  }
  const nextGridState = await persistAggressiveRecoveryMode({
    dependencies,
    marketId,
    gridState,
  })
  const nextEvaluationInput = createAggressiveEvaluationInput({
    ...input,
    gridState: nextGridState,
  })
  decision = await evaluate(nextEvaluationInput)
  return {
    decision,
    evaluationInput: nextEvaluationInput,
  }
}

async function prepareAggressiveEvaluation({
  dependencies,
  symbol,
  pairConfig,
  marketPrice,
  shutdownRecoveryOnly,
} = {}) {
  const metadata = getAggressiveMarketMetadata({
    dependencies,
    symbol,
  })
  const evaluationId = dependencies.nextEvaluationId()
  const gridState = await resolveAggressiveGridState({
    dependencies,
    marketId: metadata.market.id,
    pairConfig,
    marketPrice,
  })
  const evaluationInput = createAggressiveEvaluationInput({
    dependencies,
    symbol,
    pairConfig,
    marketPrice,
    metadata,
    evaluationId,
    shutdownRecoveryOnly,
    gridState,
  })
  const evaluate = dependencies.evaluateAggressiveStrategy ?? evaluateAggressiveStrategy
  const evaluated = await evaluateAggressiveDecisionWithStickyRecovery({
    dependencies,
    evaluationInput,
    evaluate,
    gridState,
    marketId: metadata.market.id,
    input: {
      dependencies,
      symbol,
      pairConfig,
      marketPrice,
      metadata,
      evaluationId,
      shutdownRecoveryOnly,
    },
  })
  return {
    symbol,
    metadata,
    evaluationId,
    evaluationInput: evaluated.evaluationInput,
    decision: suppressAggressiveBuyPlans({
      decision: evaluated.decision,
      blocker: getAggressiveBuyAdmissionBlocker({
        dependencies,
        symbol,
        shutdownRecoveryOnly,
      }),
    }),
  }
}

async function submitPreparedAggressiveEvaluation({
  dependencies,
  context,
  pairConfig,
} = {}) {
  const { symbol, metadata, evaluationId, evaluationInput, decision } = context
  const submission = await submitAggressiveGridPlans({
    dependencies,
    decision,
    marketId: metadata.market.id,
    pairConfig,
    marketMetadata: metadata,
  })
  if (submission.ok !== true) {
    return submission
  }
  const executedDecision = submission.data.decision
  logAggressiveStrategyEvaluation({
    dependencies,
    evaluationInput,
    decision: executedDecision,
    evaluationId,
    symbol,
    marketId: metadata.market.id,
  })
  return toResult({
    data: {
      strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
      symbol,
      evaluationId,
      decision: executedDecision,
      submittedOrders: submission.data.submittedOrders,
      deferred: submission.data.deferred,
    },
  })
}

async function runAggressiveStrategyEvaluation({
  dependencies,
  options,
  pairConfig,
  marketPrice,
} = {}) {
  const context = await prepareAggressiveEvaluation({
    dependencies,
    symbol: options.symbol,
    pairConfig,
    marketPrice,
    shutdownRecoveryOnly: options.shutdownRecoveryOnly === true,
  })
  return submitPreparedAggressiveEvaluation({
    dependencies,
    context,
    pairConfig,
  })
}

function validateAggressiveTransitionRoute({
  dependencies,
  symbol,
  pairConfig,
  preflightOnly,
} = {}) {
  if (!pairConfig || pairConfig.enabled !== true) {
    return toResult({
      data: {
        skipped: true,
        reason: "NO_AGGRESSIVE_EXECUTION_ROUTE",
      },
    })
  }
  if (dependencies.pairs?.[symbol] || dependencies.recoverySellerPairs?.[symbol]) {
    return toResult({
      error: new Error("GC-aggressive execution routes cannot overlap CG or RS routes"),
    })
  }
  if (preflightOnly === true) {
    return toResult({
      data: {
        skipped: true,
        reason: "PREFLIGHT_ONLY",
      },
    })
  }
  return undefined
}

function getAggressiveTransitionGateResult({
  dependencies,
  symbol,
  shutdownRecoveryOnly,
} = {}) {
  return getEvaluationGateResult({
    dependencies,
    symbol,
    shutdownRecoveryOnly,
  })
}
function createAggressiveLatestTransitionEvaluator(dependencies = {}) {
  return async function evaluateAggressiveLatestTransition(options = {}) {
    const { symbol, shutdownRecoveryOnly = false } = options
    const pairConfig = dependencies.aggressivePairs?.[symbol]
    const routeResult = validateAggressiveTransitionRoute({
      dependencies,
      symbol,
      pairConfig,
      preflightOnly: options.preflightOnly,
    })
    if (routeResult) {
      return routeResult
    }
    const gateResult = getAggressiveTransitionGateResult({
      dependencies,
      symbol,
      shutdownRecoveryOnly,
    })
    if (gateResult.data || gateResult.errors) {
      return gateResult
    }
    try {
      return await runAggressiveStrategyEvaluation({
        dependencies,
        options,
        pairConfig,
        marketPrice: gateResult.marketPrice,
      })
    } catch (error) {
      dependencies.logger?.error?.({
        message: "Harvester GC-aggressive evaluation failed",
        symbol,
        error,
      })
      return toResult({
        error,
      })
    }
  }
}
async function evaluateRecoverySellerTransitionForMarket({
  dependencies,
  options,
  conservativeResult,
} = {}) {
  if (!shouldEvaluateRecoverySellerTransition({
    dependencies,
    options,
  })) {
    return conservativeResult
  }
  const { symbol } = options
  const logger = dependencies.recoverySellerLogger ?? dependencies.logger
  logRecoverySellerEvaluationStarted({
    logger,
    symbol,
  })
  try {
    const recoverySellerResult = await runRecoverySellerTransition({
      dependencies,
      options,
      logger,
    })
    return handleRecoverySellerTransitionResult({
      conservativeResult,
      recoverySellerResult,
      logger,
      symbol,
    })
  } catch (error) {
    logRecoverySellerEvaluationFailed({
      logger,
      symbol,
      error,
    })
    return toResult({ error })
  }
}

export function createLatestTransitionEvaluator(dependencies = {}) {
  const evaluateAggressiveLatestTransition = createAggressiveLatestTransitionEvaluator(dependencies)
  const evaluateConservativeLatestTransition = createConservativeLatestTransitionEvaluator({
    ...dependencies,
    evaluateLatestTransition: (options) => evaluateConservativeLatestTransition(options),
  })
  return async function evaluateLatestTransition(options = {}) {
    if (dependencies.aggressivePairs?.[options.symbol]?.enabled === true) {
      return evaluateAggressiveLatestTransition(options)
    }
    const conservativeResult = await evaluateConservativeLatestTransition(options)
    return evaluateRecoverySellerTransitionForMarket({
      dependencies,
      options,
      conservativeResult,
    })
  }
}
