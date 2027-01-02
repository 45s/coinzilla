import { compareDecimal } from "@coinzilla/utils"
import { findGridBuyPriceLevels } from "../domain/calculations.js"
import {
  createGridRuntimeError,
  GRID_RUNTIME_ERROR_CODES,
} from "../domain/runtime-error.js"
import { StrategyId } from "../../../shared/domain/strategy-ids.js"
import { traceGridOrder } from "./trace-order.js"

const START_DELAY_MS = 10_000
import {
  createStartOperation,
  isMarketReady,
  isPositiveDecimalPrice,
} from "./market-startup-workflow.js"

function resolvePriceObservationSkip({ context,
  currentPrice } = {}) {
  if (context.stopped || context.stopping) {
    return {
      reasonCode: "GRID_RUNTIME_STOPPING",
      explanation: "Grid ignored the price event because its runtime is stopping.",
    }
  }
  if (context.submissionUnresolved) {
    return {
      reasonCode: "GRID_SUBMISSION_OUTCOME_UNKNOWN",
      explanation: "Grid is blocked because a previous broker submission has an unknown outcome; exact broker/client order identity reconciliation is required before any new order decision.",
    }
  }
  if (!isPositiveDecimalPrice(currentPrice)) {
    return {
      reasonCode: "GRID_MARKET_PRICE_INVALID",
      explanation: "Grid ignored the price event because the price is not a positive exact decimal string.",
    }
  }
  if (currentPrice === context.currentPrice) {
    return {
      reasonCode: "GRID_MARKET_PRICE_UNCHANGED",
      explanation: "Grid ignored the price event because it matches the current observed price.",
    }
  }
  if (!isMarketReady(context)) {
    return {
      reasonCode: "GRID_TRADING_NOT_READY",
      explanation: "Grid received the price event but its strategy-specific trading readiness gate is closed.",
    }
  }
  return null
}

function createPriceObservationResult({ outcome,
  action,
  reasonCode,
  explanation,
  ...details } = {}) {
  return {
    decision: {
      outcome,
      action,
      reasonCode,
      explanation,
    },
    ...details,
  }
}

function isPriceWithinGridRange({
      context,
      currentPrice,
    }) {
  return compareDecimal({
    left: currentPrice,
    right: context.settings.minRangePrice,
  }) >= 0 &&
    compareDecimal({
      left: currentPrice,
      right: context.settings.maxRangePrice,
    }) <= 0
}

async function startIfWarm({
      context,
      start,
    }) {
  const elapsedMs = context.stats.runningTimeInSeconds * 1000
  if (context.running) {
    traceGridOrder({
      context,
      stage: "startup.warmup.decision",
      details: {
        elapsedMs,
        thresholdMs: START_DELAY_MS,
        outcome: "ALREADY_RUNNING",
        reasonCode: "GRID_ALREADY_RUNNING",
        reason: "REASON: Grid runtime is already running; initial BUY placement is not repeated.",
      },
    })
    return null
  }
  if (elapsedMs > START_DELAY_MS) {
    traceGridOrder({
      context,
      stage: "startup.warmup.decision",
      details: {
        elapsedMs,
        thresholdMs: START_DELAY_MS,
        outcome: "READY",
        reasonCode: "GRID_STARTUP_DELAY_ELAPSED",
        reason: "REASON: Grid runtime warm-up duration exceeded the configured initial-order delay.",
      },
    })
    return start()
  }
  traceGridOrder({
    context,
    stage: "startup.warmup.decision",
    details: {
      elapsedMs,
      thresholdMs: START_DELAY_MS,
      outcome: "WAIT",
      reasonCode: "GRID_STARTUP_DELAY",
      reason: "REASON: Grid runtime warm-up duration has not exceeded the configured initial-order delay.",
    },
  })
  return {
    started: false,
    deferred: true,
    reason: "grid-startup-delay",
  }
}

function resolveTransitionBuyPrice({
      context,
      currentPrice,
    }) {
  const level = context.levelsInfo.get(currentPrice)
  const previousLevel = context.levelsInfo.get(level?.buyPrice)
  const hasSellOrder = level?.orders.some((order) => order.side === "SELL")
  if (!previousLevel || previousLevel.orders.length !== 0 || hasSellOrder) {
    return undefined
  }
  return previousLevel.buyPrice
}

function resolveGridStartFailureReasonCode({ startResult } = {}) {
  if (startResult.unknown === true) {
    return "GRID_INITIAL_ORDER_SUBMISSION_OUTCOME_UNKNOWN"
  }
  if (startResult.rejected === true) {
    return "GRID_INITIAL_ORDER_SUBMISSION_REJECTED"
  }
  if (typeof startResult.reasonCode === "string" && startResult.reasonCode.length > 0) {
    return startResult.reasonCode.startsWith("GRID_")
      ? startResult.reasonCode
      : `GRID_SUBMISSION_${startResult.reasonCode}`
  }
  const waitingReasonCodes = {
    "grid-startup-delay": "GRID_STARTUP_DELAY",
    "trading-not-ready": "GRID_TRADING_NOT_READY",
    "market-price-unavailable": "GRID_MARKET_PRICE_UNAVAILABLE",
  }
  return waitingReasonCodes[startResult.reason] ??
    "GRID_INITIAL_ORDER_SUBMISSION_NOT_ACKNOWLEDGED"
}

function resolveGridStartFailureOutcome({ startResult,
  reasonCode } = {}) {
  if (startResult.reason === "runtime-stopping") {
    return "SKIPPED"
  }
  if (startResult.unknown === true || startResult.rejected === true) {
    return "BLOCKED"
  }
  if (startResult.deferred === true ||
      reasonCode !== "GRID_INITIAL_ORDER_SUBMISSION_NOT_ACKNOWLEDGED") {
    return "WAIT"
  }
  return "BLOCKED"
}

function resolveGridStartFailureExplanation({ startResult,
  outcome } = {}) {
  if (outcome === "SKIPPED") {
    return "Grid stopped the initial BUY batch because runtime shutdown was requested."
  }
  if (startResult.unknown === true) {
    const brokerReason = startResult.brokerReason ??
      "the broker submission outcome could not be confirmed"
    const brokerReasonCode = startResult.brokerReasonCode
      ? ` (${startResult.brokerReasonCode})`
      : ""
    return `Grid initial BUY submission outcome is UNKNOWN${brokerReasonCode}: ${brokerReason}. Exact broker/client order identity reconciliation is required before retrying.`
  }
  if (startResult.rejected === true) {
    const brokerReason = startResult.brokerReason ?? "the broker rejected the initial BUY order"
    const brokerReasonCode = startResult.brokerReasonCode
      ? ` (${startResult.brokerReasonCode})`
      : ""
    return `Grid initial BUY submission was rejected${brokerReasonCode}: ${brokerReason}.`
  }
  if (startResult.reason === "grid-startup-delay") {
    return "Grid has a valid price and is waiting for its configured startup delay before submitting initial BUY levels."
  }
  if (startResult.reason === "trading-not-ready") {
    return "Grid has a valid price but its strategy-specific trading readiness gate is closed."
  }
  if (startResult.reason === "market-price-unavailable") {
    return "Grid cannot start initial BUY placement because no valid current market price is available."
  }
  if (typeof startResult.submissionExplanation === "string" &&
      startResult.submissionExplanation.length > 0) {
    return `Grid initial BUY placement was deferred by the submission gate: ${startResult.submissionExplanation}`
  }
  return "Grid initial BUY placement is deferred because the submission gate has not acknowledged the next order."
}

function createGridStartDecision({ startResult } = {}) {
  if (!startResult) {
    return null
  }
  if (startResult.started === true) {
    if (startResult.alreadyRunning === true) {
      return createPriceObservationResult({
        outcome: "NO_ACTION",
        action: "NO_ACTION",
        reasonCode: "GRID_ALREADY_RUNNING",
        explanation: "Grid is already running; the current market event does not start a second initial order batch.",
      })
    }
    if (startResult.initialBuyLevels === 0) {
      return createPriceObservationResult({
        outcome: "NO_ACTION",
        action: "NO_ACTION",
        reasonCode: "GRID_NO_INITIAL_BUY_LEVELS",
        explanation: "Grid started successfully but no configured BUY level is below the current market price; it will wait for an eligible price transition.",
        initialBuyLevels: 0,
      })
    }
    return createPriceObservationResult({
      outcome: "ACCEPTED",
      action: "START_INITIAL_BUYS",
      reasonCode: "GRID_INITIAL_BUY_LEVELS_SUBMITTED",
      explanation: `Grid submitted ${startResult.initialBuyLevels} initial BUY levels after its startup delay.`,
      initialBuyLevels: startResult.initialBuyLevels,
    })
  }
  const reasonCode = resolveGridStartFailureReasonCode({ startResult })
  const outcome = resolveGridStartFailureOutcome({
    startResult,
    reasonCode,
  })
  const resolvedReasonCode = outcome === "SKIPPED"
    ? "GRID_RUNTIME_STOPPING"
    : reasonCode
  return createPriceObservationResult({
    outcome,
    action: "NO_ACTION",
    reasonCode: resolvedReasonCode,
    explanation: resolveGridStartFailureExplanation({
      startResult,
      outcome,
    }),
    initialBuyLevels: startResult.initialBuyLevels ?? 0,
  })
}

function createGridTransitionRejectedDecision({ submission,
  buyPrice } = {}) {
  const brokerReasonCode = submission.error?.code
    ? ` (${submission.error.code})`
    : ""
  const brokerReason = submission.error?.message ??
    "the broker rejected the replacement BUY order"
  return createPriceObservationResult({
    outcome: "BLOCKED",
    action: "NO_ACTION",
    reasonCode: "GRID_TRANSITION_BUY_REJECTED",
    explanation: `Grid replacement BUY at ${buyPrice} was rejected${brokerReasonCode}: ${brokerReason}.`,
  })
}

function createGridTransitionDeferredDecision({ submission,
  buyPrice } = {}) {
  let reasonCode = "GRID_TRANSITION_BUY_NOT_ACKNOWLEDGED"
  const submissionReasonCode = submission?.reasonCode
  if (typeof submissionReasonCode === "string" && submissionReasonCode.length > 0) {
    reasonCode = submissionReasonCode.startsWith("GRID_")
      ? submissionReasonCode
      : `GRID_SUBMISSION_${submissionReasonCode}`
  }
  let explanation = "Grid identified an eligible level transition, but the replacement BUY was not acknowledged; the level remains eligible for safe retry."
  if (typeof submission?.reason === "string" && submission.reason.length > 0) {
    explanation = `Grid replacement BUY at ${buyPrice} was deferred by the submission gate: ${submission.reason}`
  }
  return createPriceObservationResult({
    outcome: "WAIT",
    action: "NO_ACTION",
    reasonCode,
    explanation,
  })
}

function createGridTransitionSubmissionDecision({ submission,
  buyPrice } = {}) {
  if (submission?.unknown === true) {
    return createPriceObservationResult({
      outcome: "BLOCKED",
      action: "NO_ACTION",
      reasonCode: "GRID_TRANSITION_BUY_OUTCOME_UNKNOWN",
      explanation: `Grid replacement BUY at ${buyPrice} has an UNKNOWN broker outcome; exact broker/client order identity reconciliation is required before retrying. ${submission.reason ?? submission.error?.message ?? ""}`,
    })
  }
  if (submission?.rejected === true) {
    return createGridTransitionRejectedDecision({
      submission,
      buyPrice,
    })
  }
  if (!submission || submission.deferred === true) {
    return createGridTransitionDeferredDecision({
      submission,
      buyPrice,
    })
  }
  return createPriceObservationResult({
    outcome: "ACCEPTED",
    action: "PLACE_TRANSITION_BUY",
    reasonCode: "GRID_TRANSITION_BUY_SUBMITTED",
    explanation: `Grid submitted a replacement BUY at ${buyPrice} for the observed level transition.`,
  })
}

function traceGridPriceTransitionInput({ context, currentPrice }) {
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

async function processGridPendingFillEvidence({ context, currentPrice, processPendingFilledOrders }) {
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

function traceGridPriceTransitionCandidate({ context, currentPrice, buyPrice }) {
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

function traceGridPriceTransitionDecision({ context, currentPrice, buyPrice, decision, submission }) {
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
  traceGridPriceTransitionInput({ context, currentPrice })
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
  traceGridPriceTransitionCandidate({ context, currentPrice, buyPrice })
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
  const skip = resolvePriceObservationSkip({ context, currentPrice })
  if (skip) {
    return createSkippedMarketPriceDecision(skip)
  }
  if (!isPriceWithinGridRange({ context, currentPrice })) {
    return createPriceObservationResult({
      outcome: "WAIT",
      action: "NO_ACTION",
      reasonCode: "GRID_PRICE_OUTSIDE_CONFIGURED_RANGE",
      explanation: "Grid retained its current levels because the observed market price is outside the configured range.",
    })
  }
  context.currentPrice = currentPrice
  const startResult = await startIfWarm({ context, start })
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

function traceMarketPriceObservationInput({ context, currentPrice, marketPriceTimestamp, marketEventId }) {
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

function traceMarketPriceDecisionFailure({ context, currentPrice, marketPriceTimestamp, marketEventId, error }) {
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

function traceMarketPriceDecisionOutput({ context, currentPrice, marketPriceTimestamp, marketEventId, decision }) {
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
