import { assertDecimalString,
 compareDecimal } from "@coinzilla/utils"
import { findGridBuyPriceLevels } from "../domain/calculations.js"
import {
  createGridRuntimeError,
  GRID_RUNTIME_ERROR_CODES,
} from "../domain/runtime-error.js"
import { StrategyId } from "../../../shared/domain/strategy-ids.js"
import { traceGridOrder } from "./trace-order.js"

const START_DELAY_MS = 10_000
const RATE_LIMIT_ORDER_INDEX = 99
const BATCH_DELAY_MS = 10_000

function isPositiveDecimalPrice(value) {
  if (typeof value !== "string") {
    return false
  }
  try {
    assertDecimalString({
      value,
      field: "currentPrice",
    })
    return compareDecimal({
      left: value,
      right: "0",
    }) > 0
  } catch {
    return false
  }
}

function isMarketReady(context) {
  return context.isTradingReady({
    symbol: context.settings.symbol,
    strategyId: StrategyId.GRID,
  })
}

function isGridRuntimeStopping(context) {
  return context.stopped || context.stopping
}

function createGridRuntimeStoppingStartResult(submittedOrders) {
  return {
    started: false,
    deferred: true,
    reason: "runtime-stopping",
    initialBuyLevels: submittedOrders,
  }
}

function resolveGridInitialSubmissionFailureDetails(submission = {}) {
  const {
    rejected: isRejected = false,
    unknown = false,
    reason: submissionReason,
    reasonCode = null,
    error,
  } = submission
  const {
    code: brokerReasonCode = null,
    message: brokerReason = null,
  } = error ?? {}
  let reason = "initial-order-submission-not-acknowledged"
  if (unknown) {
    reason = "initial-order-submission-outcome-unknown"
  } else if (isRejected) {
    reason = "initial-order-submission-rejected"
  } else if (submissionReason) {
    reason = submissionReason
  }
  return {
    deferred: !isRejected,
    rejected: isRejected,
    unknown,
    reason,
    reasonCode,
    submissionExplanation: submissionReason ?? null,
    brokerReasonCode,
    brokerReason,
    error,
  }
}

function createGridInitialOrderSubmissionFailure({ submission,
  submittedOrders } = {}) {
  return {
    started: false,
    ...resolveGridInitialSubmissionFailureDetails(submission ?? {}),
    initialBuyLevels: submittedOrders,
  }
}

function isGridOrderSubmissionUnavailable(submission) {
  return !submission || submission.deferred === true ||
    submission.rejected === true || submission.unknown === true
}

function traceSkippedInitialBuyCandidate({ context,
  candidate,
  index,
  reason }) {
  traceGridOrder({
    context,
    stage: "initial_buy.candidate.skipped",
    details: {
      side: "BUY",
      price: candidate,
      candidateIndex: index,
      outcome: "SKIPPED",
      reasonCode: "GRID_RUNTIME_STOPPING",
      reason,
    },
  })
}

async function waitForInitialBuyBatchDelay({ context,
  candidate,
  index,
  submittedOrders }) {
  if (index !== RATE_LIMIT_ORDER_INDEX) {
    return false
  }
  const waitStartedAt = context.now()
  traceGridOrder({
    context,
    stage: "initial_buy.rate_limit_wait.input",
    details: {
      candidateIndex: index,
      submittedOrders,
      durationMs: BATCH_DELAY_MS,
      outcome: "WAITING",
      reason: "Grid is applying its configured batch delay before dispatching the next initial BUY candidate.",
    },
  })
  await context.wait(BATCH_DELAY_MS)
  traceGridOrder({
    context,
    stage: "initial_buy.rate_limit_wait.output",
    details: {
      candidateIndex: index,
      submittedOrders,
      durationMs: Math.max(0, context.now() - waitStartedAt),
      outcome: "COMPLETED",
      reason: "REASON: The configured delay elapsed before the next initial BUY candidate was evaluated.",
    },
  })
  if (!isGridRuntimeStopping(context)) {
    return false
  }
  traceSkippedInitialBuyCandidate({
    context,
    candidate,
    index,
    reason: "Initial BUY candidate was skipped because Grid shutdown was requested during the batch delay.",
  })
  return true
}

function getInitialBuySubmissionOutcome(submission) {
  if (submission?.unknown) {
    return "UNKNOWN"
  }
  if (submission?.rejected) {
    return "REJECTED"
  }
  if (submission?.deferred) {
    return "DEFERRED"
  }
  return submission ? "ACKNOWLEDGED" : "NOT_ACKNOWLEDGED"
}

function getInitialBuySubmissionReason(submission) {
  if (submission?.reason) {
    return submission.reason
  }
  if (submission?.error?.message) {
    return submission.error.message
  }
  return submission
    ? "REASON: The submission port acknowledged the initial BUY candidate."
    : "REASON: The submission port returned no acknowledgement for the initial BUY candidate."
}

async function dispatchInitialBuyCandidate({ context,
  placeOrder,
  candidate,
  index,
  submittedOrders }) {
  traceGridOrder({
    context,
    stage: "initial_buy.candidate.input",
    details: {
      side: "BUY",
      price: candidate,
      candidateIndex: index,
      submittedOrders,
      candidateCount: context.initialBuyCandidateCount,
      outcome: "SUBMITTING",
    },
  })
  const submission = await placeOrder({
    side: "BUY",
    price: candidate,
  })
  traceGridOrder({
    context,
    stage: "initial_buy.candidate.output",
    details: {
      side: "BUY",
      price: candidate,
      candidateIndex: index,
      submittedOrders,
      outcome: getInitialBuySubmissionOutcome(submission),
      reasonCode: submission?.reasonCode ?? submission?.error?.code,
      reason: getInitialBuySubmissionReason(submission),
      orderId: submission?.brokerOrderId ?? submission?.orderId ?? submission?.id,
      clientOrderId: submission?.clientOrderId,
      brokerOrderId: submission?.brokerOrderId,
      error: submission?.error,
    },
  })
  return submission
}

async function submitGridInitialOrderCandidate({
  context,
  placeOrder,
  candidate,
  index,
  submittedOrders,
} = {}) {
  if (isGridRuntimeStopping(context)) {
    traceSkippedInitialBuyCandidate({
      context,
      candidate,
      index,
      reason: "Initial BUY candidate was skipped because Grid shutdown was requested.",
    })
    return createGridRuntimeStoppingStartResult(submittedOrders)
  }
  if (await waitForInitialBuyBatchDelay({ context,
    candidate,
    index,
    submittedOrders })) {
    return createGridRuntimeStoppingStartResult(submittedOrders)
  }
  const submission = await dispatchInitialBuyCandidate({
    context,
    placeOrder,
    candidate,
    index,
    submittedOrders,
  })
  if (isGridOrderSubmissionUnavailable(submission)) {
    return createGridInitialOrderSubmissionFailure({
      submission,
      submittedOrders,
    })
  }
  return null
}

async function startInitialOrders({
  context,
  placeOrder,
}) {
  const candidates = findGridBuyPriceLevels({
    currentPrice: context.currentPrice,
    levelsInfo: context.levelsInfo,
  })
  context.initialBuyCandidateCount = candidates.length
  traceGridOrder({
    context,
    stage: "initial_buy.batch.input",
    details: {
      currentPrice: context.currentPrice,
      candidateCount: candidates.length,
      candidatePrices: candidates,
      outcome: "STARTED",
      reason: "REASON: Initial BUY candidates are the configured empty Grid levels below the accepted current market price.",
    },
  })
  let submittedOrders = 0
  for (let index = 0; index < candidates.length; index += 1) {
    const result = await submitGridInitialOrderCandidate({
      context,
      placeOrder,
      candidate: candidates[index],
      index,
      submittedOrders,
    })
    if (result) {
      return result
    }
    submittedOrders += 1
  }
  return {
    started: true,
    initialBuyLevels: submittedOrders,
  }
}

async function runInitialGridStart({ context,
  placeOrder,
  startedAt }) {
  context.running = true
  traceGridOrder({
    context,
    stage: "startup.initial_buy_batch.input",
    details: {
      currentPrice: context.currentPrice,
      outcome: "STARTED",
    },
  })
  const result = await startInitialOrders({ context,
    placeOrder })
  if (result.started !== true) {
    context.running = false
  }
  traceGridStartResult({ context,
    result,
    startedAt,
    completed: false })
  return result
}

function getGridStartOutcome(result) {
  if (result.unknown) {
    return "UNKNOWN"
  }
  if (result.rejected) {
    return "REJECTED"
  }
  if (result.deferred) {
    return "DEFERRED"
  }
  return result.started ? "STARTED" : "NOT_STARTED"
}

function getGridStartReason({ result, completed }) {
  if (result.reason) {
    return result.reason
  }
  if (result.explanation) {
    return result.explanation
  }
  if (result.started === true) {
    return completed
      ? "REASON: Grid startup completed with its required initial BUY orders acknowledged."
      : "REASON: Every required initial BUY candidate was acknowledged and registered."
  }
  return completed
    ? "REASON: Grid startup did not complete initial BUY placement; inspect the outcome and pending level evidence."
    : "REASON: Grid did not complete initial BUY placement; inspect the outcome and pending level evidence."
}

function traceGridStartResult({ context,
  result,
  startedAt,
  completed }) {
  traceGridOrder({
    context,
    stage: completed ? "startup.request.output" : "startup.initial_buy_batch.output",
    details: {
      outcome: getGridStartOutcome(result),
      reasonCode: result.reasonCode,
      reason: getGridStartReason({ result, completed }),
      submittedOrderCount: completed ? undefined : result.submittedOrders ?? 0,
      error: completed ? undefined : result.error,
      durationMs: Math.max(0, context.now() - startedAt),
    },
  })
}

function createGridStartGateResult({ context,
  startedAt }) {
  if (context.submissionUnresolved) {
    const result = {
      started: false,
      deferred: true,
      unknown: true,
      reasonCode: "GRID_SUBMISSION_OUTCOME_UNKNOWN",
      reason: "A previous Grid broker submission has an unknown outcome; exact broker/client order identity reconciliation is required before retrying.",
    }
    traceGridOrder({
      context,
      stage: "startup.request.output",
      details: {
        outcome: "BLOCKED",
        reasonCode: result.reasonCode,
        reason: `REASON: ${result.reason}`,
        durationMs: Math.max(0, context.now() - startedAt),
      },
    })
    return result
  }
  if (!isMarketReady(context)) {
    return traceGridStartWait({
      context,
      startedAt,
      reason: "trading-not-ready",
      reasonCode: "GRID_TRADING_NOT_READY",
      explanation: "Grid account/user-data readiness is not open; initial BUY orders were not attempted.",
    })
  }
  if (!isPositiveDecimalPrice(context.currentPrice)) {
    return traceGridStartWait({
      context,
      startedAt,
      reason: "market-price-unavailable",
      reasonCode: "GRID_MARKET_PRICE_UNAVAILABLE",
      explanation: "Grid has no positive exact-decimal market price from which to select initial BUY levels.",
    })
  }
  if (context.running) {
    const result = { started: true,
      alreadyRunning: true }
    traceGridOrder({
      context,
      stage: "startup.request.output",
      details: {
        outcome: "ALREADY_RUNNING",
        reasonCode: "GRID_ALREADY_RUNNING",
        reason: "REASON: Grid runtime is already running; initial BUY orders are not repeated.",
        durationMs: Math.max(0, context.now() - startedAt),
      },
    })
    return result
  }
  return undefined
}

function traceGridStartWait({ context,
  startedAt,
  reason,
  reasonCode,
  explanation }) {
  const result = { started: false,
    deferred: true,
    reason }
  traceGridOrder({
    context,
    stage: "startup.request.output",
    details: {
      outcome: "WAIT",
      reasonCode,
      reason: `REASON: ${explanation}`,
      durationMs: Math.max(0, context.now() - startedAt),
    },
  })
  return result
}

function traceGridStartFailure({ context,
  error,
  startedAt }) {
  traceGridOrder({
    context,
    stage: "startup.request.failure",
    details: {
      outcome: "FAILED",
      errorCode: error?.code,
      errorName: error?.name,
      errorMessage: error?.message,
      reason: `REASON: Grid startup failed: ${error?.message ?? "no underlying error message was provided"}.`,
      error,
      durationMs: Math.max(0, context.now() - startedAt),
    },
  })
}

async function awaitGridStart({ context,
  startedAt }) {
  try {
    const result = await context.startPromise
    traceGridStartResult({ context,
      result,
      startedAt,
      completed: true })
    return result
  } catch (error) {
    context.running = false
    traceGridStartFailure({ context,
      error,
      startedAt })
    throw error
  } finally {
    context.startPromise = undefined
  }
}

function createStartOperation({ context,
  placeOrder }) {
  return async function start() {
    const startedAt = context.now()
    traceGridOrder({
      context,
      stage: "startup.request.input",
      details: {
        startedAt,
        currentPrice: context.currentPrice,
        outcome: "REQUESTED",
      },
    })
    if (context.stopped || context.stopping) {
      const error = createGridRuntimeError({
        code: GRID_RUNTIME_ERROR_CODES.RUNTIME_STOPPED,
        message: "Grid runtime is stopped.",
        context: { symbol: context.settings.symbol },
      })
      traceGridOrder({
        context,
        stage: "startup.request.failure",
        details: {
          outcome: "REJECTED",
          reasonCode: error.code,
          reason: `REASON: ${error.message}`,
          error,
        },
      })
      throw error
    }
    const gateResult = createGridStartGateResult({ context,
      startedAt })
    if (gateResult) {
      return gateResult
    }
    if (context.startPromise) {
      traceGridOrder({
        context,
        stage: "startup.request.output",
        details: {
          outcome: "JOINED_IN_FLIGHT_START",
          reasonCode: "GRID_START_ALREADY_IN_FLIGHT",
          reason: "REASON: Another caller already owns the initial Grid start operation; this caller joins its result.",
        },
      })
      return context.startPromise
    }
    context.startPromise = runInitialGridStart({ context,
      placeOrder,
      startedAt })
    return awaitGridStart({ context,
      startedAt })
  }
}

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

async function processGridLevelTransition({
  context,
  currentPrice,
  placeOrder,
  processPendingFilledOrders,
} = {}) {
  traceGridOrder({
    context,
    stage: "price_transition.input",
    details: {
      currentPrice,
      previousPrice: context.currentPrice,
      outcome: "EVALUATING",
    },
  })
  const fillProcessingStartedAt = context.now()
  await processPendingFilledOrders()
  traceGridOrder({
    context,
    stage: "price_transition.fill_processing.output",
    details: {
      currentPrice,
      durationMs: Math.max(0, context.now() - fillProcessingStartedAt),
      pendingFilledOrderCount: context.pendingFilledOrders.size,
      pendingFillReconciliationCount: context.pendingFillReconciliation.size,
      outcome: "COMPLETED",
      reason: "REASON: Canonical pending-fill processing completed; unresolved fill counts are included in this output.",
    },
  })
  const buyPrice = resolveTransitionBuyPrice({
    context,
    currentPrice,
  })
  if (buyPrice === undefined) {
    return createPriceObservationResult({
      outcome: "NO_ACTION",
      action: "NO_ACTION",
      reasonCode: "GRID_NO_LEVEL_TRANSITION",
      explanation: "Grid observed a fresh in-range price; no unoccupied prior BUY level is eligible for a replacement order.",
    })
  }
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
  const submission = await placeOrder({
    side: "BUY",
    price: buyPrice,
  })
  const decision = createGridTransitionSubmissionDecision({
    submission,
    buyPrice,
  })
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
  return decision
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
  let decision
  try {
    const skip = resolvePriceObservationSkip({
      context,
      currentPrice,
    })
    if (skip) {
      decision = createPriceObservationResult({
        outcome: skip.reasonCode === "GRID_TRADING_NOT_READY" ? "WAIT" :
          skip.reasonCode === "GRID_SUBMISSION_OUTCOME_UNKNOWN" ? "BLOCKED" : "SKIPPED",
        action: "NO_ACTION",
        ...skip,
      })
    } else if (!isPriceWithinGridRange({ context,
      currentPrice })) {
      decision = createPriceObservationResult({
        outcome: "WAIT",
        action: "NO_ACTION",
        reasonCode: "GRID_PRICE_OUTSIDE_CONFIGURED_RANGE",
        explanation: "Grid retained its current levels because the observed market price is outside the configured range.",
      })
    } else {
      context.currentPrice = currentPrice
      const startResult = await startIfWarm({ context,
        start })
      const startDecision = createGridStartDecision({ startResult })
      decision = startDecision ?? await processGridLevelTransition({
        context,
        currentPrice,
        placeOrder,
        processPendingFilledOrders,
      })
    }
  } catch (error) {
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
    throw error
  }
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
