import { assertDecimalString,
 compareDecimal } from "@coinzilla/utils"
import { findGridBuyPriceLevels } from "../domain/calculations.js"
import {
  createGridRuntimeError,
  GRID_RUNTIME_ERROR_CODES,
} from "../domain/runtime-error.js"
import { StrategyId } from "../../../shared/domain/strategy-ids.js"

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
    reason: submissionReason,
    reasonCode = null,
    error,
  } = submission
  const {
    code: brokerReasonCode = null,
    message: brokerReason = null,
  } = error ?? {}
  let reason = "initial-order-submission-not-acknowledged"
  if (isRejected) {
    reason = "initial-order-submission-rejected"
  } else if (submissionReason) {
    reason = submissionReason
  }
  return {
    deferred: !isRejected,
    rejected: isRejected,
    reason,
    reasonCode,
    submissionExplanation: submissionReason ?? null,
    brokerReasonCode,
    brokerReason,
  }
}

function createGridInitialOrderSubmissionFailure({ submission, submittedOrders } = {}) {
  return {
    started: false,
    ...resolveGridInitialSubmissionFailureDetails(submission ?? {}),
    initialBuyLevels: submittedOrders,
  }
}

function isGridOrderSubmissionUnavailable(submission) {
  return !submission || submission.deferred === true || submission.rejected === true
}

async function submitGridInitialOrderCandidate({
  context,
  placeOrder,
  candidate,
  index,
  submittedOrders,
} = {}) {
  if (isGridRuntimeStopping(context)) {
    return createGridRuntimeStoppingStartResult(submittedOrders)
  }
  if (index === RATE_LIMIT_ORDER_INDEX) {
    await context.wait(BATCH_DELAY_MS)
    if (isGridRuntimeStopping(context)) {
      return createGridRuntimeStoppingStartResult(submittedOrders)
    }
  }
  const submission = await placeOrder({
    side: "BUY",
    price: candidate,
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

function createStartOperation({ context,
placeOrder }) {
  return async function start() {
    if (context.stopped || context.stopping) {
      throw createGridRuntimeError({
        code: GRID_RUNTIME_ERROR_CODES.RUNTIME_STOPPED,
        message: "Grid runtime is stopped",
        context: { symbol: context.settings.symbol },
      })
    }
    if (!isMarketReady(context)) {
      return { started: false,
      deferred: true,
      reason: "trading-not-ready" }
    }
    if (!isPositiveDecimalPrice(context.currentPrice)) {
      return { started: false,
      deferred: true,
      reason: "market-price-unavailable" }
    }
    if (context.running) {
      return { started: true,
      alreadyRunning: true }
    }
    if (context.startPromise) {
      return context.startPromise
    }
    context.startPromise = (async () => {
      context.running = true
      const result = await startInitialOrders({ context,
      placeOrder })
      if (result.started !== true) {
        context.running = false
      }
      return result
    })()
    try {
      return await context.startPromise
    } catch (error) {
      context.running = false
      throw error
    } finally {
      context.startPromise = undefined
    }
  }
}

function resolvePriceObservationSkip({ context, currentPrice } = {}) {
  if (context.stopped || context.stopping) {
    return {
      reasonCode: "GRID_RUNTIME_STOPPING",
      explanation: "Grid ignored the price event because its runtime is stopping.",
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

function createPriceObservationResult({ outcome, action, reasonCode, explanation, ...details } = {}) {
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
  if (context.running) {
    return null
  }
  if (context.stats.runningTimeInSeconds * 1000 > START_DELAY_MS) {
    return start()
  }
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

function resolveGridStartFailureOutcome({ startResult, reasonCode } = {}) {
  if (startResult.reason === "runtime-stopping") {
    return "SKIPPED"
  }
  if (startResult.rejected === true) {
    return "BLOCKED"
  }
  if (startResult.deferred === true ||
      reasonCode !== "GRID_INITIAL_ORDER_SUBMISSION_NOT_ACKNOWLEDGED") {
    return "WAIT"
  }
  return "BLOCKED"
}

function resolveGridStartFailureExplanation({ startResult, outcome } = {}) {
  if (outcome === "SKIPPED") {
    return "Grid stopped the initial BUY batch because runtime shutdown was requested."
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

function createGridTransitionRejectedDecision({ submission, buyPrice } = {}) {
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

function createGridTransitionDeferredDecision({ submission, buyPrice } = {}) {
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

function createGridTransitionSubmissionDecision({ submission, buyPrice } = {}) {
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
  await processPendingFilledOrders()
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
  const submission = await placeOrder({
    side: "BUY",
    price: buyPrice,
  })
  return createGridTransitionSubmissionDecision({
    submission,
    buyPrice,
  })
}

async function observeGridPrice({
  context,
  currentPrice,
  placeOrder,
  processPendingFilledOrders,
  start,
} = {}) {
  const skip = resolvePriceObservationSkip({
    context,
    currentPrice,
  })
  if (skip) {
    return createPriceObservationResult({
      outcome: skip.reasonCode === "GRID_TRADING_NOT_READY" ? "WAIT" : "SKIPPED",
      action: "NO_ACTION",
      ...skip,
    })
  }
  if (!isPriceWithinGridRange({
    context,
    currentPrice,
  })) {
    context.logger.warn({
      message: "Grid price outside configured range",
      symbol: context.settings.symbol,
      price: currentPrice,
      reasonCode: "GRID_PRICE_OUTSIDE_CONFIGURED_RANGE",
      reason: "Grid retained its current levels because the observed market price is outside the configured range.",
    })
    return createPriceObservationResult({
      outcome: "WAIT",
      action: "NO_ACTION",
      reasonCode: "GRID_PRICE_OUTSIDE_CONFIGURED_RANGE",
      explanation: "Grid retained its current levels because the observed market price is outside the configured range.",
    })
  }
  context.currentPrice = currentPrice
  const startResult = await startIfWarm({
    context,
    start,
  })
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

function createPriceObserver({
  context,
  placeOrder,
  processPendingFilledOrders,
  start,
}) {
  return ({ currentPrice } = {}) => observeGridPrice({
    context,
    currentPrice,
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
