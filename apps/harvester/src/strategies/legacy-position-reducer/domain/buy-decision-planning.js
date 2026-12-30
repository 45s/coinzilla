import {
  addDecimal,
  compareDecimal,
  maxDecimal,
  multiplyDecimal,
  roundDecimalToIncrement,
  subtractDecimal,
} from "@coinzilla/utils"
import { calculateInitialBuyPrice } from "../../../shared/domain/initial-buy-price.js"
import { assertPositiveDecimal, validateBuyDecisionInput } from "./buy-decision-input.js"
import { createStopResult } from "./buy-decision-cycle.js"
import {
  applyLegacyPositionReducerLifecycleTransition,
  createLegacyPositionReducerLifecycleDecision,
} from "./lifecycle-decision.js"
import { LEGACY_POSITION_REDUCER_LIFECYCLE_OUTCOMES } from "./stop-decision.js"

function getReadinessBlock({ strategyStopped, marketPaused, reconciliationComplete }) {
  if (strategyStopped) {
    return {
      outcome: LEGACY_POSITION_REDUCER_LIFECYCLE_OUTCOMES.BLOCK,
      reasonCode: "STRATEGY_STOPPED",
      explanation: "Legacy Position Reducer is stopped by its operator and may not create a new BUY",
    }
  }
  if (marketPaused) {
    return {
      outcome: LEGACY_POSITION_REDUCER_LIFECYCLE_OUTCOMES.BLOCK,
      reasonCode: "MARKET_PAUSED",
      explanation: "The market is paused and Legacy Position Reducer may not create a new BUY",
    }
  }
  if (!reconciliationComplete) {
    return {
      outcome: LEGACY_POSITION_REDUCER_LIFECYCLE_OUTCOMES.WAIT,
      reasonCode: "RECONCILIATION_INCOMPLETE",
      explanation: "Legacy Position Reducer cannot create a new BUY while order, fill, inventory or reservation reconciliation is incomplete",
    }
  }
  return undefined
}

function resolveBuyQuoteFeeRate({ pairConfig, marketMetadata }) {
  const { makerRate, takerRate } = pairConfig.fees
  return marketMetadata.orderType === "LIMIT_MAKER"
    ? makerRate
    : maxDecimal({
      left: makerRate,
      right: takerRate,
    })
}

function createBuyPlan({ marketPrice, pairConfig, marketMetadata, rules, hasRecoveryPosition, lastBuyPrice }) {
  if (hasRecoveryPosition && lastBuyPrice === undefined) {
    throw new Error("Active Legacy Position Reducer Position requires reconciled completed-BUY VWAP before the next standing BUY")
  }
  const referencePrice = hasRecoveryPosition ? lastBuyPrice : marketPrice.price
  assertPositiveDecimal({
    value: referencePrice,
    field: "lastBuyPrice",
  })
  const buyPrice = calculateInitialBuyPrice({
    lastTradePrice: referencePrice,
    priceStepPercent: String(pairConfig.priceStepPercent),
    priceTickSize: rules.priceTickSize,
  }).price
  const buyQuantity = roundDecimalToIncrement({
    value: String(pairConfig.orderQuantity),
    increment: rules.quantityStepSize,
    direction: "down",
  })
  const buyNotional = multiplyDecimal({
    left: buyPrice,
    right: buyQuantity,
  })
  const quoteFeeRate = resolveBuyQuoteFeeRate({
    pairConfig,
    marketMetadata,
  })
  const buyQuoteCommitment = addDecimal({
    left: buyQuoteCommitment,
    right: multiplyDecimal({
      left: buyNotional,
      right: quoteFeeRate,
    }),
  })
  return {
    hasRecoveryPosition,
    buyPrice,
    buyQuantity,
    buyNotional,
    quoteFeeRate,
    buyQuoteCommitment,
  }
}

function getBuyFilterReason({ plan, rules, limits }) {
  if (compareDecimal({
    left: plan.buyQuantity,
    right: "0",
  }) <= 0) {
    return "QUANTITY_INCREMENT"
  }
  if (!limits.quantityMeetsMinimum) {
    return "MIN_QUANTITY"
  }
  if (!limits.notionalMeetsMinimum) {
    return "MIN_NOTIONAL"
  }
  if (!limits.quantityWithinMaximum) {
    return "MAX_QUANTITY"
  }
  if (!limits.notionalWithinMaximum) {
    return "MAX_NOTIONAL"
  }
  if (rules.minPrice && compareDecimal({
    left: plan.buyPrice,
    right: rules.minPrice,
  }) < 0) {
    return "MIN_PRICE"
  }
  return "MAX_PRICE"
}

function evaluateBuyExchangeFilters({ plan, rules }) {
  const quantityMeetsMinimum = compareDecimal({
    left: plan.buyQuantity,
    right: rules.minQuantity,
  }) >= 0
  const notionalMeetsMinimum = compareDecimal({
    left: plan.buyNotional,
    right: rules.minNotional,
  }) >= 0
  const quantityWithinMaximum = !rules.maxQuantity ||
    compareDecimal({
      left: plan.buyQuantity,
      right: rules.maxQuantity,
    }) <= 0
  const notionalWithinMaximum = !rules.maxNotional ||
    compareDecimal({
      left: plan.buyNotional,
      right: rules.maxNotional,
    }) <= 0
  const priceWithinFilters =
    (!rules.minPrice || compareDecimal({
      left: plan.buyPrice,
      right: rules.minPrice,
    }) >= 0) &&
    (!rules.maxPrice || compareDecimal({
      left: plan.buyPrice,
      right: rules.maxPrice,
    }) <= 0)

  if (quantityMeetsMinimum && notionalMeetsMinimum &&
      quantityWithinMaximum && notionalWithinMaximum && priceWithinFilters) {
    return undefined
  }
  return getBuyFilterReason({
    plan,
    rules,
    limits: {
      quantityMeetsMinimum,
      notionalMeetsMinimum,
      quantityWithinMaximum,
      notionalWithinMaximum,
      priceWithinFilters,
    },
  })
}

function isInvestmentLimitExceeded({ investmentLimit, recoverySpent, cumulativeNetSellProceeds, pendingBuyCommitment, buyQuoteCommitment }) {
  if (investmentLimit === undefined) {
    return false
  }
  const outstandingRecovery = maxDecimal({
    left: "0",
    right: subtractDecimal({
      left: recoverySpent,
      right: cumulativeNetSellProceeds,
    }),
  })
  const committedExposure = addDecimal({
    left: outstandingRecovery,
    right: pendingBuyCommitment,
  })
  const proposedExposure = addDecimal({
    left: committedExposure,
    right: buyNotional,
  })
  return compareDecimal({
    left: proposedExposure,
    right: investmentLimit,
  }) > 0
}

function createBuyDisposition({ reason, plan, rules, pairConfig }) {
  if (reason === "QUANTITY_INCREMENT") {
    return Object.freeze({
      status: "EXCHANGE_CONSTRAINED_BUY",
      reason,
      configuredQuantity: String(pairConfig.orderQuantity),
      quantityStepSize: rules.quantityStepSize,
    })
  }
  return Object.freeze({
    status: "EXCHANGE_CONSTRAINED_BUY",
    reason,
    price: plan.buyPrice,
    quantity: plan.buyQuantity,
    notional: plan.buyNotional,
    minimumQuantity: rules.minQuantity,
    minimumNotional: rules.minNotional,
    ...(rules.minPrice ? { minimumPrice: rules.minPrice } : {}),
    ...(rules.maxPrice ? { maximumPrice: rules.maxPrice } : {}),
    ...(rules.maxQuantity ? { maximumQuantity: rules.maxQuantity } : {}),
    ...(rules.maxNotional ? { maximumNotional: rules.maxNotional } : {}),
  })
}

function createLifecycleResult({ stopState, previousDecision, decision, action, buyDisposition }) {
  const gated = applyLegacyPositionReducerLifecycleTransition({
    stopState,
    previousDecision,
    nextDecision: decision,
  })
  return Object.freeze({
    stopState: gated.stopState,
    ...(gated.stopState.status === "STOPPED" ? { stopDecision: gated.stopState.decision } : {}),
    decision: gated.decision,
    ...(gated.decision.outcome === LEGACY_POSITION_REDUCER_LIFECYCLE_OUTCOMES.SUBMIT && action
      ? { action }
      : {}),
    ...(buyDisposition ? { buyDisposition } : {}),
  })
}


function getPendingBuyCommitmentResult({ stopState, pendingBuyCommitment } = {}) {
  if (compareDecimal({
    left: pendingBuyCommitment,
    right: "0",
  }) <= 0) {
    return undefined
  }
  return {
    result: createStopResult({
      stopState,
      explanation: "Legacy Position Reducer has an unresolved BUY commitment without an identifiable active order",
    }),
  }
}

function evaluateBuyReadiness({
  stopState,
  previousDecision,
  marketPrice,
  pairConfig,
  marketMetadata,
  recoveryPosition,
  cycleState,
  cumulativeNetSellProceeds,
  pendingBuyCommitment,
  activeOrders,
  strategyStopped,
  marketPaused,
  reconciliationComplete,
}) {
  const rules = validateBuyDecisionInput({
    marketPrice,
    pairConfig,
    marketMetadata,
    recoveryPosition,
    cycleState,
    cumulativeNetSellProceeds,
    pendingBuyCommitment,
    activeOrders,
    strategyStopped,
    marketPaused,
    reconciliationComplete,
  })
  const pendingCommitmentResult = getPendingBuyCommitmentResult({
    stopState,
    pendingBuyCommitment,
  })
  if (pendingCommitmentResult) {
    return pendingCommitmentResult
  }
  const readinessBlock = getReadinessBlock({
    strategyStopped,
    marketPaused,
    reconciliationComplete,
  })
  if (readinessBlock) {
    const decision = createLegacyPositionReducerLifecycleDecision({
      outcome: readinessBlock.outcome,
      reasonCode: readinessBlock.reasonCode,
      explanation: readinessBlock.explanation,
    })
    return {
      result: createLifecycleResult({
        stopState,
        previousDecision,
        decision,
      }),
    }
  }
  return {
    rules,
  }
}

function getBuyExchangeFilterResult({ stopState, previousDecision, filterReason, plan, rules, pairConfig } = {}) {
  if (!filterReason) {
    return undefined
  }
  const decision = createLegacyPositionReducerLifecycleDecision({
    outcome: LEGACY_POSITION_REDUCER_LIFECYCLE_OUTCOMES.BLOCK,
    reasonCode: "BUY_EXCHANGE_FILTER_REJECTED",
    explanation: `Legacy Position Reducer BUY is outside the current exchange filters: ${filterReason}`,
  })
  return {
    result: createLifecycleResult({
      stopState,
      previousDecision,
      decision,
      buyDisposition: createBuyDisposition({
        reason: filterReason,
        plan,
        rules,
        pairConfig,
      }),
    }),
  }
}

function getBuyInvestmentLimitResult({
  stopState,
  previousDecision,
  pairConfig,
  recoverySpent,
  cumulativeNetSellProceeds,
  pendingBuyCommitment,
  buyQuoteCommitment,
} = {}) {
  if (!isInvestmentLimitExceeded({
    investmentLimit: pairConfig.investmentLimit,
    recoverySpent,
    cumulativeNetSellProceeds,
    pendingBuyCommitment,
    buyQuoteCommitment,
  })) {
    return undefined
  }
  const decision = createLegacyPositionReducerLifecycleDecision({
    outcome: LEGACY_POSITION_REDUCER_LIFECYCLE_OUTCOMES.BLOCK,
    reasonCode: "INVESTMENT_LIMIT_REACHED",
    explanation: "Legacy Position Reducer's own per-pair investment limit blocks another BUY tranche",
  })
  return {
    result: createLifecycleResult({
      stopState,
      previousDecision,
      decision,
    }),
  }
}

function evaluateBuyCandidate({
  stopState,
  previousDecision,
  marketPrice,
  pairConfig,
  marketMetadata,
  rules,
  cumulativeNetSellProceeds,
  pendingBuyCommitment,
  lastBuyPrice,
}) {
  const plan = createBuyPlan({
    marketPrice,
    pairConfig,
    marketMetadata,
    rules,
    hasRecoveryPosition: rules.hasRecoveryPosition,
    lastBuyPrice,
  })
  const filterReason = evaluateBuyExchangeFilters({
    plan,
    rules,
  })
  const filterResult = getBuyExchangeFilterResult({
    stopState,
    previousDecision,
    filterReason,
    plan,
    rules,
    pairConfig,
  })
  if (filterResult) {
    return filterResult
  }
  const investmentLimitResult = getBuyInvestmentLimitResult({
    stopState,
    previousDecision,
    pairConfig,
    recoverySpent: rules.recoverySpent,
    cumulativeNetSellProceeds,
    pendingBuyCommitment,
    buyQuoteCommitment: plan.buyQuoteCommitment,
  })
  if (investmentLimitResult) {
    return investmentLimitResult
  }
  return {
    plan,
  }
}

function createBuySubmitResult({
  stopState,
  previousDecision,
  marketMetadata,
  cycleState,
  plan,
}) {
  const decision = createLegacyPositionReducerLifecycleDecision({
    outcome: LEGACY_POSITION_REDUCER_LIFECYCLE_OUTCOMES.SUBMIT,
    reasonCode: "BUY_TRANCHE_ELIGIBLE",
    explanation: "Legacy Position Reducer BUY tranche passed its pure policy and exchange-filter checks",
  })
  return createLifecycleResult({
    stopState,
    previousDecision,
    decision,
    action: Object.freeze({
      side: "BUY",
      purpose: "RECOVERY_BUY",
      cycleId: cycleState.cycleId,
      positionId: cycleState.positionId,
      type: marketMetadata.orderType,
      price: plan.buyPrice,
      quantity: plan.buyQuantity,
      notional: plan.buyNotional,
      quoteFeeRate: plan.quoteFeeRate,
      reason: plan.hasRecoveryPosition ? "NEXT_STANDING_BUY" : "INITIAL_BUY",
    }),
  })
}

/**
 * Evaluate one LPR BUY tranche using the established Conservative cadence,
 * configured orderQuantity, percentage-below-reference pricing and exchange
 * tick/step checks. This function is pure: it creates an intent decision only.
 *
 * activeOrders must contain only orders already resolved as owned by this LPR
 * market/cycle through OrderRegistry ownership. Shared account balance and
 * aggregate reservations remain the Trading Engine allocator's responsibility.
 *
 * @param {object} input Pure market, pair, recovery accounting, order and STOP snapshots.
 * @returns {object} Immutable lifecycle decision and optional BUY intent.
 */
export function evaluateReadyLegacyPositionReducerBuyDecision({
  stopState,
  previousDecision,
  marketPrice,
  pairConfig,
  marketMetadata,
  recoveryPosition,
  cycleState,
  cumulativeNetSellProceeds,
  pendingBuyCommitment,
  activeOrders,
  strategyStopped,
  marketPaused,
  reconciliationComplete,
  lastBuyPrice,
} = {}) {
  const readiness = evaluateBuyReadiness({
    stopState,
    previousDecision,
    marketPrice,
    pairConfig,
    marketMetadata,
    recoveryPosition,
    cycleState,
    cumulativeNetSellProceeds,
    pendingBuyCommitment,
    activeOrders,
    strategyStopped,
    marketPaused,
    reconciliationComplete,
  })
  if (readiness.result) {
    return readiness.result
  }
  const candidate = evaluateBuyCandidate({
    stopState,
    previousDecision,
    marketPrice,
    pairConfig,
    marketMetadata,
    rules: readiness.rules,
    cumulativeNetSellProceeds,
    pendingBuyCommitment,
    lastBuyPrice,
  })
  if (candidate.result) {
    return candidate.result
  }
  return createBuySubmitResult({
    stopState,
    previousDecision,
    marketMetadata,
    cycleState,
    plan: candidate.plan,
  })
}

