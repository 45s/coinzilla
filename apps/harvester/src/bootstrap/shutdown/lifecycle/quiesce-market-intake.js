import { drainAcceptedMarketWork } from "./drain-market-work.js"
import {
  publishClosingAuditOrThrow,
  reproveAndPublishClosingAuditIfUnsafe,
} from "./publish-closing-audit.js"

function getResultErrors({ result, fallbackMessage }) {
  if (Array.isArray(result)) {
    return result
  }
  if (result?.ok === false) {
    return result.errors?.length > 0 ? result.errors : [new Error(fallbackMessage)]
  }
  return []
}

async function quiesceMarketIntakeAndDrain(context) {
  // Stop accepting new callbacks without unsubscribing yet. If safety or the
  // CLOSING barrier fails, subscriptions can be resumed without reconnecting.
  context.state.marketIntakeStopped = true
  context.marketIntakeErrors = await drainAcceptedMarketWork({
    context,
    marketPhase: "MARKET_WORK_DRAIN_PRE_UNSUBSCRIBE",
    userDataPhase: "USER_DATA_DRAIN_PRE_UNSUBSCRIBE",
  })
  return context.marketIntakeErrors
}
async function stopMarketIntakeFeeds(context) {
  // The callback fence is already active and every accepted price/book task
  // was drained before CLOSING. Unsubscribe only after that durable barrier.
  const stopResult = await context.failureRecorder.runPhaseSafely({
    phase: "MARKET_INTAKE_STOP",
    operation: () => context.stopMarketIntake({
      subscriptions: context.subscriptions,
      bookSubscriptions: context.bookSubscriptions,
    }),
    stage: "MARKET_INTAKE_STOP",
    message: "Shutdown market-intake stop failed",
    auditReason: "MARKET_INTAKE_SHUTDOWN_FAILED",
  })
  const stopErrors = getResultErrors({
    result: stopResult,
    fallbackMessage: "Shutdown market-intake stop failed",
  })
  context.marketIntakeErrors = [
    ...context.marketIntakeErrors,
    ...stopErrors,
  ]
  return context.marketIntakeErrors
}
async function quiesceMarketIntakeForClosing(context) {
  // Quiesce market callbacks and drain accepted work while subscriptions,
  // user-data, operator control and the broker remain available.
  const errors = await quiesceMarketIntakeAndDrain(context)
  if (errors.length > 0) {
    context.state.marketIntakeStopped = false
    await publishClosingAuditOrThrow(context)
    throw new AggregateError(errors, "Accepted market work could not be drained safely")
  }
  try {
    const closingAuditRefreshed = await reproveAndPublishClosingAuditIfUnsafe(context)
    if (!closingAuditRefreshed) {
      await publishClosingAuditOrThrow(context)
    }
  } catch (error) {
    context.state.marketIntakeStopped = false
    throw error
  }
}
async function stopMarketIntakeAfterClosing(context) {
  // The CLOSING barrier has passed. The synchronous callback fence and
  // pre-CLOSING task drain are complete, so unsubscribe without reopening
  // callback processing or accepting more market work.
  const errors = await stopMarketIntakeFeeds(context)
  if (errors.length > 0) {
    // Resume callbacks for any subscriptions that remained active after a
    // partial unsubscribe failure; BUYs remain gated and user-data stays live.
    context.state.marketIntakeStopped = false
    await publishClosingAuditOrThrow(context)
    throw new AggregateError(errors, "Market intake could not be stopped and drained safely")
  }
}

export {
  quiesceMarketIntakeForClosing,
  stopMarketIntakeAfterClosing,
}
