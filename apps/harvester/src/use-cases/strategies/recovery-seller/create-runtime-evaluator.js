import { toResult } from "@coinzilla/utils"
import { evaluateRecoverySellerSellDecision } from "../../../domain/strategies/recovery-seller/evaluate-sell-decision.js"
import { createRecoverySellerTransitionEvaluator } from "./create-transition-evaluator.js"

function assertRuntimeDependencies({
  recoverySellerWorkflow,
  recoverySellerStopWorkflow,
  getRecoverySellerMarketMetadata,
  getAccountSnapshot,
  isMarketPriceFresh,
  isStopping,
  hasBlockingOpenOrdersForSymbol,
  submitOrder,
}) {
  const dependencies = [
    [recoverySellerWorkflow?.getTransitionSnapshot, "recoverySellerWorkflow.getTransitionSnapshot"],
    [recoverySellerStopWorkflow?.getState, "recoverySellerStopWorkflow.getState"],
    [recoverySellerStopWorkflow?.isBuyAdmissionBlocked, "recoverySellerStopWorkflow.isBuyAdmissionBlocked"],
    [recoverySellerStopWorkflow?.isSellAdmissionBlocked, "recoverySellerStopWorkflow.isSellAdmissionBlocked"],
    [getRecoverySellerMarketMetadata, "getRecoverySellerMarketMetadata"],
    [getAccountSnapshot, "getAccountSnapshot"],
    [isMarketPriceFresh, "isMarketPriceFresh"],
    [isStopping, "isStopping"],
    [hasBlockingOpenOrdersForSymbol, "hasBlockingOpenOrdersForSymbol"],
    [submitOrder, "submitOrder"],
  ]
  for (const [dependency, name] of dependencies) {
    if (typeof dependency !== "function") {
      throw new TypeError(`${name} must be a function`)
    }
  }
}

function isMarketPaused({ state, symbol }) {
  return state.paused?.has(symbol) === true ||
    state.durablePausedMarkets?.has(symbol) === true ||
    state.operatorPausedMarkets?.has(symbol) === true
}

async function getRecoverySellerRuntimeSnapshot({
  input,
  recoverySellerWorkflow,
  recoverySellerStopWorkflow,
  getAccountSnapshot,
  getPortfolio,
  isMarketPriceFresh,
  isStopping,
  hasBlockingOpenOrdersForSymbol,
}) {
  const { symbol, state, marketPrice, marketMetadata, pairConfig } = input
  const [accountSnapshot, stopState] = await Promise.all([
    getAccountSnapshot({ symbol }),
    recoverySellerStopWorkflow.getState(),
  ])
  const buyAdmissionBlocked = stopState?.status === "STOPPED" ||
    recoverySellerStopWorkflow.isBuyAdmissionBlocked() === true
  const sellAdmissionBlocked = recoverySellerStopWorkflow.isSellAdmissionBlocked() === true
  const strategyStopped = isStopping() === true
  const marketPaused = isMarketPaused({
    state,
    symbol,
  })
  const reconciliationComplete =
    hasBlockingOpenOrdersForSymbol({ symbol }) === false &&
    isMarketPriceFresh(marketPrice) === true &&
    state.requiresReconciliation !== true &&
    state.safetyHaltRequired !== true &&
    state.accountingFailed !== true
  const snapshot = recoverySellerWorkflow.getTransitionSnapshot({
    marketMetadata,
    pairConfig,
    accountSnapshot,
    stopState,
    strategyStopped,
    buyAdmissionBlocked,
    sellAdmissionBlocked,
    marketPaused,
    reconciliationComplete,
    thirdAssetFeeQuoteValue: pairConfig.thirdAssetFeeQuoteValue,
  })
  const portfolioReaderAvailable = typeof recoverySellerWorkflow.getPortfolio === "function"
  const canonicalPortfolioReaderAvailable = typeof getPortfolio === "function"
  const portfolio = portfolioReaderAvailable ? recoverySellerWorkflow.getPortfolio() : undefined
  const canonicalPortfolio = canonicalPortfolioReaderAvailable ? getPortfolio() : undefined
  return {
    ...snapshot,
    marketId: marketMetadata.market.id,
    portfolioReaderAvailable,
    canonicalPortfolioReaderAvailable,
    portfolioStateShared: canonicalPortfolioReaderAvailable && canonicalPortfolio === portfolio,
    portfolioPositions: Array.isArray(portfolio?.positions)
      ? portfolio.positions.map((position) => position.value)
      : [],
    canonicalPortfolioPositions: Array.isArray(canonicalPortfolio?.positions)
      ? canonicalPortfolio.positions.map((position) => position.value)
      : [],
  }
}

function readDiagnosticAmount(value) {
  return value?.amount ?? value ?? null
}

function createRecoverySellerPositionDiagnostic({ recoveryPosition }) {
  const position = recoveryPosition?.value ?? recoveryPosition
  if (!position) {
    return null
  }
  return Object.freeze({
    quantity: readDiagnosticAmount(position.quantity),
    spent: readDiagnosticAmount(position.spent),
    quoteNetCashFlow: readDiagnosticAmount(position.quoteNetCashFlow),
  })
}

function createRecoverySellerActiveOrderDiagnostic({ order }) {
  return Object.freeze({
    clientOrderId: order.clientOrderId ?? null,
    side: order.side ?? null,
    status: order.status ?? null,
    executedQuantity: readDiagnosticAmount(order.executedQuantity),
  })
}

function createRecoverySellerRuntimeSnapshotDiagnostic({ input, snapshot }) {
  return Object.freeze({
    message: "Harvester Recovery Seller runtime snapshot",
    symbol: input.symbol,
    marketId: snapshot.marketId ?? input.marketMetadata?.market?.id ?? null,
    portfolioReaderAvailable: snapshot.portfolioReaderAvailable === true,
    canonicalPortfolioReaderAvailable: snapshot.canonicalPortfolioReaderAvailable === true,
    portfolioStateShared: snapshot.portfolioStateShared === true,
    canonicalPortfolioPositions: snapshot.canonicalPortfolioPositions ?? [],
    marketPrice: input.marketPrice?.price ?? null,
    cycleState: snapshot.cycleState ?? null,
    recoveryPosition: createRecoverySellerPositionDiagnostic({
      recoveryPosition: snapshot.recoveryPosition,
    }),
    planInput: snapshot.planInput ?? null,
    portfolioPositions: snapshot.portfolioPositions ?? [],
    activeOrders: Object.freeze(snapshot.activeOrders.map((order) =>
      createRecoverySellerActiveOrderDiagnostic({ order }))),
    marketPaused: snapshot.marketPaused,
    reconciliationComplete: snapshot.reconciliationComplete,
    strategyStopped: snapshot.strategyStopped,
    buyAdmissionBlocked: snapshot.buyAdmissionBlocked,
    sellAdmissionBlocked: snapshot.sellAdmissionBlocked,
  })
}

function createRuntimeTransitionEvaluator({
  recoverySellerWorkflow,
  recoverySellerStopWorkflow,
  getRecoverySellerMarketMetadata,
  getAccountSnapshot,
  getPortfolio,
  isMarketPriceFresh,
  isStopping,
  hasBlockingOpenOrdersForSymbol,
  submitOrder,
  authorizeAction,
  evaluateBuyDecision,
  evaluateSellDecision,
  logger,
}) {
  assertRuntimeDependencies({
    recoverySellerWorkflow,
    recoverySellerStopWorkflow,
    getRecoverySellerMarketMetadata,
    getAccountSnapshot,
    getPortfolio,
    isMarketPriceFresh,
    isStopping,
    hasBlockingOpenOrdersForSymbol,
    submitOrder,
  })
  return createRecoverySellerTransitionEvaluator({
    getSnapshot: async (input) => {
      const snapshot = await getRecoverySellerRuntimeSnapshot({
        input,
        recoverySellerWorkflow,
        recoverySellerStopWorkflow,
        getAccountSnapshot,
        getPortfolio,
        isMarketPriceFresh,
        isStopping,
        hasBlockingOpenOrdersForSymbol,
      })
      logger?.debug?.(createRecoverySellerRuntimeSnapshotDiagnostic({
        input,
        snapshot,
      }))
      return snapshot
    },
    submitOrder,
    authorizeAction,
    evaluateBuyDecision,
    evaluateSellDecision,
  })
}

async function evaluateRecoverySellerRuntimeInput({
  input,
  recoverySellerPairs,
  isMarketPriceFresh,
  getRecoverySellerMarketMetadata,
  evaluateTransition,
}) {
  const { symbol } = input
  const marketPrice = input.state?.prices?.get(symbol)
  if (!marketPrice || isMarketPriceFresh(marketPrice) !== true) {
    return toResult({
      data: {
        skipped: true,
        reason: "MARKET_PRICE_NOT_FRESH",
      },
    })
  }
  const pairConfig = recoverySellerPairs?.[symbol]
  if (!pairConfig) {
    return toResult({
      data: {
        skipped: true,
        reason: "RECOVERY_SELLER_PAIR_NOT_CONFIGURED",
      },
    })
  }
  const marketMetadata = await getRecoverySellerMarketMetadata({ symbol })
  if (!marketMetadata) {
    return toResult({
      error: new TypeError(`Recovery Seller market metadata is unavailable for ${symbol}`),
    })
  }
  const result = await evaluateTransition({
    ...input,
    symbol,
    marketPrice,
    marketMetadata,
    pairConfig,
  })
  if (result?.ok === true || result?.ok === false) {
    return result
  }
  if (!result || typeof result !== "object" || Array.isArray(result)) {
    return toResult({
      error: new TypeError("Recovery Seller transition evaluator returned an invalid result"),
    })
  }
  return toResult({
    data: result,
  })
}

async function resolveRecoverySellerSellPlanContext({
  symbol,
  recoverySellerPairs,
  getRecoverySellerMarketMetadata,
}) {
  const pairConfig = recoverySellerPairs?.[symbol]
  if (!pairConfig) {
    return toResult({
      error: new TypeError(`Recovery Seller pair configuration is unavailable for ${symbol}`),
    })
  }
  const marketMetadata = await getRecoverySellerMarketMetadata({ symbol })
  if (!marketMetadata) {
    return toResult({
      error: new TypeError(`Recovery Seller market metadata is unavailable for ${symbol}`),
    })
  }
  return toResult({
    data: {
      pairConfig,
      marketMetadata,
    },
  })
}

function getRecoverySellerSellPlanCycleState({ snapshot }) {
  return snapshot.cycleState
    ? {
      ...snapshot.cycleState,
      status: "ACCUMULATING",
      sellOrderIdentity: null,
      terminalOrderStatus: null,
      terminalReconciled: false,
      profitabilityEligible: null,
    }
    : snapshot.cycleState
}

function createRecoverySellerSellPlanPreview({
  snapshot,
  pairConfig,
  marketMetadata,
  evaluateSellDecision,
}) {
  const cycleState = getRecoverySellerSellPlanCycleState({
    snapshot,
  })
  const { planInput } = snapshot
  const sellDecision = (evaluateSellDecision ?? evaluateRecoverySellerSellDecision)({
    pairConfig,
    marketMetadata,
    cycleState,
    stopState: snapshot.stopState,
    planInput,
  })
  return toResult({
    data: {
      snapshot,
      sellDecision,
    },
  })
}

function resolveRecoverySellerSellPlanPreviewInput({ recoverySellerWorkflow, snapshot } = {}) {
  if (typeof recoverySellerWorkflow.getSellPlanPreviewInput === "function") {
    return recoverySellerWorkflow.getSellPlanPreviewInput({ snapshot })
  }
  if (snapshot.cycleState?.sellOrderIdentity) {
    throw new Error("Recovery Seller active SELL preview requires its durable reservation boundary")
  }
  return snapshot.planInput
}

async function getRecoverySellerSellPlan({
  input,
  recoverySellerWorkflow,
  recoverySellerStopWorkflow,
  recoverySellerPairs,
  getRecoverySellerMarketMetadata,
  getAccountSnapshot,
  getPortfolio,
  isMarketPriceFresh,
  isStopping,
  hasBlockingOpenOrdersForSymbol,
  evaluateSellDecision,
}) {
  try {
    const { symbol } = input
    const contextResult = await resolveRecoverySellerSellPlanContext({
      symbol,
      recoverySellerPairs,
      getRecoverySellerMarketMetadata,
    })
    if (contextResult?.ok !== true) {
      return contextResult
    }
    const { pairConfig, marketMetadata } = contextResult.data
    const snapshot = await getRecoverySellerRuntimeSnapshot({
      input: {
        ...input,
        symbol,
        marketPrice: typeof input.state?.prices?.get === "function"
          ? input.state.prices.get(symbol)
          : undefined,
        marketMetadata,
        pairConfig,
      },
      recoverySellerWorkflow,
      recoverySellerStopWorkflow,
      getAccountSnapshot,
      getPortfolio,
      isMarketPriceFresh,
      isStopping,
      hasBlockingOpenOrdersForSymbol,
    })
    const planInput = resolveRecoverySellerSellPlanPreviewInput({
      recoverySellerWorkflow,
      snapshot,
    })
    return createRecoverySellerSellPlanPreview({
      snapshot: {
        ...snapshot,
        planInput,
      },
      pairConfig,
      marketMetadata,
      evaluateSellDecision,
    })
  } catch (error) {
    return toResult({ error })
  }
}

export function createRecoverySellerRuntimeEvaluator({
  recoverySellerWorkflow,
  recoverySellerStopWorkflow,
  recoverySellerPairs,
  getRecoverySellerMarketMetadata,
  getAccountSnapshot,
  getPortfolio,
  isMarketPriceFresh,
  isStopping,
  hasBlockingOpenOrdersForSymbol,
  submitOrder,
  authorizeAction,
  evaluateBuyDecision,
  evaluateSellDecision,
  logger,
} = {}) {
  const evaluateTransition = createRuntimeTransitionEvaluator({
    recoverySellerWorkflow,
    recoverySellerStopWorkflow,
    getRecoverySellerMarketMetadata,
    getAccountSnapshot,
    getPortfolio,
    isMarketPriceFresh,
    isStopping,
    hasBlockingOpenOrdersForSymbol,
    submitOrder,
    authorizeAction,
    evaluateBuyDecision,
    evaluateSellDecision,
    logger,
  })
  const evaluate = (input = {}) => evaluateRecoverySellerRuntimeInput({
    input,
    recoverySellerPairs,
    isMarketPriceFresh,
    getRecoverySellerMarketMetadata,
    evaluateTransition,
  })
  evaluate.getSellPlan = (input = {}) => getRecoverySellerSellPlan({
    input,
    recoverySellerWorkflow,
    recoverySellerStopWorkflow,
    recoverySellerPairs,
    getRecoverySellerMarketMetadata,
    getAccountSnapshot,
    getPortfolio,
    isMarketPriceFresh,
    isStopping,
    hasBlockingOpenOrdersForSymbol,
    evaluateSellDecision,
  })
  return evaluate
}
