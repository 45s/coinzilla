import {
  assertDecimalString,
  compareDecimal,
} from "@coinzilla/utils"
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

function getGridStartReason({ result,
  completed }) {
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
      reason: getGridStartReason({ result,
        completed }),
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


export { createStartOperation,
  isPositiveDecimalPrice,
  isMarketReady }
