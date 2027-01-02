import { traceGridOrder } from "./trace-order.js"

import { createStartOperation } from "./market-startup-workflow.js"

import {
  createGridStartDecision,
  createGridTransitionSubmissionDecision,
  createPriceObservationResult,
  isPriceWithinGridRange,
  resolvePriceObservationSkip,
  resolveTransitionBuyPrice,
  startIfWarm,
} from "./market-decision-workflow.js"

function traceGridPriceTransitionInput({ context,
  currentPrice }) {
  traceGridOrder({
    context,
    stage: "price_transition.input",
    details: {
      currentPrice,
      previousPrice: context.currentPrice,
      outcome: "EVALUATING",
    },
  })
}

async function processGridPendingFillEvidence({ context,
  currentPrice,
  processPendingFilledOrders }) {
  const startedAt = context.now()
  await processPendingFilledOrders()
  traceGridOrder({
    context,
    stage: "price_transition.fill_processing.output",
    details: {
      currentPrice,
      durationMs: Math.max(0, context.now() - startedAt),
      pendingFilledOrderCount: context.pendingFilledOrders.size,
      pendingFillReconciliationCount: context.pendingFillReconciliation.size,
      outcome: "COMPLETED",
      reason: "REASON: Canonical pending-fill processing completed; unresolved fill counts are included in this output.",
    },
  })
}

function createNoLevelTransitionDecision() {
  return createPriceObservationResult({
    outcome: "NO_ACTION",
    action: "NO_ACTION",
    reasonCode: "GRID_NO_LEVEL_TRANSITION",
    explanation: "Grid observed a fresh in-range price; no unoccupied prior BUY level is eligible for a replacement order.",
  })
}

function traceGridPriceTransitionCandidate({ context,
  currentPrice,
  buyPrice }) {
  traceGridOrder({
    context,
    stage: "price_transition.candidate.output",
    details: {
      currentPrice,
      candidatePrice: buyPrice,
      side: "BUY",
      outcome: "ELIGIBLE",
      reasonCode: "GRID_LEVEL_TRANSITION_ELIGIBLE",
      reason: "REASON: The prior configured BUY level is empty and the current level has no active SELL order.",
    },
  })
}

function traceGridPriceTransitionDecision({ context,
  currentPrice,
  buyPrice,
  decision,
  submission }) {
  traceGridOrder({
    context,
    stage: "price_transition.decision.output",
    details: {
      currentPrice,
      candidatePrice: buyPrice,
      side: "BUY",
      outcome: decision.decision.outcome,
      action: decision.decision.action,
      reasonCode: decision.decision.reasonCode,
      reason: `REASON: ${decision.decision.explanation}`,
      error: submission?.error,
    },
  })
}

async function processGridLevelTransition({
  context,
  currentPrice,
  placeOrder,
  processPendingFilledOrders,
} = {}) {
  traceGridPriceTransitionInput({ context,
    currentPrice })
  await processGridPendingFillEvidence({
    context,
    currentPrice,
    processPendingFilledOrders,
  })
  const buyPrice = resolveTransitionBuyPrice({
    context,
    currentPrice,
  })
  if (buyPrice === undefined) {
    return createNoLevelTransitionDecision()
  }
  traceGridPriceTransitionCandidate({ context,
    currentPrice,
    buyPrice })
  const submission = await placeOrder({
    side: "BUY",
    price: buyPrice,
  })
  const decision = createGridTransitionSubmissionDecision({
    submission,
    buyPrice,
  })
  traceGridPriceTransitionDecision({
    context,
    currentPrice,
    buyPrice,
    decision,
    submission,
  })
  return decision
}

function getSkippedPriceDecisionOutcome(skip) {
  if (skip.reasonCode === "GRID_TRADING_NOT_READY") {
    return "WAIT"
  }
  if (skip.reasonCode === "GRID_SUBMISSION_OUTCOME_UNKNOWN") {
    return "BLOCKED"
  }
  return "SKIPPED"
}

function createSkippedMarketPriceDecision(skip) {
  return createPriceObservationResult({
    outcome: getSkippedPriceDecisionOutcome(skip),
    action: "NO_ACTION",
    ...skip,
  })
}

async function resolveMarketPriceDecision({
  context,
  currentPrice,
  placeOrder,
  processPendingFilledOrders,
  start,
}) {
  const skip = resolvePriceObservationSkip({ context,
    currentPrice })
  if (skip) {
    return createSkippedMarketPriceDecision(skip)
  }
  if (!isPriceWithinGridRange({ context,
    currentPrice })) {
    return createPriceObservationResult({
      outcome: "WAIT",
      action: "NO_ACTION",
      reasonCode: "GRID_PRICE_OUTSIDE_CONFIGURED_RANGE",
      explanation: "Grid retained its current levels because the observed market price is outside the configured range.",
    })
  }
  context.currentPrice = currentPrice
  const startResult = await startIfWarm({ context,
    start })
  const startDecision = createGridStartDecision({ startResult })
  if (startDecision) {
    return startDecision
  }
  return processGridLevelTransition({
    context,
    currentPrice,
    placeOrder,
    processPendingFilledOrders,
  })
}

function traceMarketPriceObservationInput({ context,
  currentPrice,
  marketPriceTimestamp,
  marketEventId }) {
  traceGridOrder({
    context,
    stage: "market_price.observation.input",
    details: {
      currentPrice,
      marketPriceTimestamp,
      marketEventId,
      previousPrice: context.currentPrice,
      minRangePrice: context.settings.minRangePrice,
      maxRangePrice: context.settings.maxRangePrice,
      levels: context.settings.levels,
      investmentLimit: context.settings.investmentLimit,
      makerRate: context.settings.fees?.makerRate,
      takerRate: context.settings.fees?.takerRate,
      pricePrecision: context.settings.pricePrecision,
      quantityPrecision: context.settings.quantityPrecision,
      priceIncrement: context.settings.priceIncrement,
      quantityIncrement: context.settings.quantityIncrement,
      outcome: "RECEIVED",
    },
  })
}

function traceMarketPriceDecisionFailure({ context,
  currentPrice,
  marketPriceTimestamp,
  marketEventId,
  error }) {
  traceGridOrder({
    context,
    stage: "market_price.decision.failure",
    details: {
      currentPrice,
      marketPriceTimestamp,
      marketEventId,
      outcome: "FAILED",
      errorCode: error?.code,
      errorName: error?.name,
      errorMessage: error?.message,
      reason: `REASON: Grid market-price decision failed: ${error?.message ?? "no underlying error message was provided"}.`,
      error,
    },
  })
}

function traceMarketPriceDecisionOutput({ context,
  currentPrice,
  marketPriceTimestamp,
  marketEventId,
  decision }) {
  traceGridOrder({
    context,
    stage: "market_price.decision.output",
    details: {
      currentPrice,
      marketPriceTimestamp,
      marketEventId,
      outcome: decision.decision.outcome,
      action: decision.decision.action,
      reasonCode: decision.decision.reasonCode,
      reason: `REASON: ${decision.decision.explanation}`,
      initialBuyLevels: decision.initialBuyLevels,
    },
  })
}

async function observeGridPrice({
  context,
  currentPrice,
  marketPriceTimestamp,
  marketEventId,
  placeOrder,
  processPendingFilledOrders,
  start,
} = {}) {
  traceMarketPriceObservationInput({
    context,
    currentPrice,
    marketPriceTimestamp,
    marketEventId,
  })
  let decision
  try {
    decision = await resolveMarketPriceDecision({
      context,
      currentPrice,
      placeOrder,
      processPendingFilledOrders,
      start,
    })
  } catch (error) {
    traceMarketPriceDecisionFailure({
      context,
      currentPrice,
      marketPriceTimestamp,
      marketEventId,
      error,
    })
    throw error
  }
  traceMarketPriceDecisionOutput({
    context,
    currentPrice,
    marketPriceTimestamp,
    marketEventId,
    decision,
  })
  return decision
}

function createPriceObserver({
  context,
  placeOrder,
  processPendingFilledOrders,
  start,
}) {
  return ({ currentPrice,
    marketPriceTimestamp,
    marketEventId } = {}) => observeGridPrice({
    context,
    currentPrice,
    marketPriceTimestamp,
    marketEventId,
    placeOrder,
    processPendingFilledOrders,
    start,
  })
}
export function createGridMarketManager({ context,
placeOrder,
processPendingFilledOrders } = {}) {
  const start = createStartOperation({ context,
  placeOrder })
  const observePrice = createPriceObserver({
    context,
    placeOrder,
    processPendingFilledOrders,
    start,
  })
  return Object.freeze({ start,
  observePrice })
}
