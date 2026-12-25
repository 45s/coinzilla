import { compareDecimal, toResult } from "@coinzilla/utils"
import { StrategyId } from "../../../../shared/domain/strategy-ids.js"
import { evaluateAggressiveStrategy } from "../domain/strategy.js"
import { submitAggressiveGridBuyPlans } from "./submit-grid-buy-plans.js"
import { submitAggressiveGridSellPlans } from "./submit-grid-sell-plans.js"
import {
  captureAggressiveGridAnchor,
  enterAggressiveGridRecovery,
  reconcileAggressiveGridRuntimeState,
} from "../domain/grid-runtime-state.js"
import { getEvaluationGateResult } from "../../../../shared/application/get-strategy-evaluation-gate.js"

import { createAggressiveStrategyError, AGGRESSIVE_STRATEGY_ERROR_CODES } from "../domain/strategy-error.js"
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
    throw createAggressiveStrategyError({ code: AGGRESSIVE_STRATEGY_ERROR_CODES.MARKET_METADATA_UNAVAILABLE,
message: "REASON: Aggressive evaluation requires authoritative market metadata" })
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
    reason: decision?.reason ?? "REASON: Aggressive evaluation returned no decision explanation.",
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
    throw createAggressiveStrategyError({ code: AGGRESSIVE_STRATEGY_ERROR_CODES.GRID_TRANSITION_UNAVAILABLE,
message: "REASON: Aggressive threshold crossed without an available account-scoped grid-state transition" })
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
        explanation: "REASON: No Aggressive execution route is available for this market; no broker order can be submitted.",
      },
    })
  }
  if (dependencies.pairs?.[symbol] || dependencies.recoverySellerPairs?.[symbol]) {
    return toResult({
      error: new Error("GC-aggressive execution routes cannot overlap Conservative or Legacy Position Reducer routes"),
    })
  }
  if (preflightOnly === true) {
    return toResult({
      data: {
        skipped: true,
        reason: "PREFLIGHT_ONLY",
        explanation: "REASON: Aggressive preflight is read-only and cannot submit an order.",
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
export function createAggressiveLatestTransitionEvaluator(dependencies = {}) {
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
