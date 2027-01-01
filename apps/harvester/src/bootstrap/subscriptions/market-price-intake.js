import { createMarketPrice } from "../../domain/market-price.js"
import { toResult } from "@coinzilla/utils"
import { attachMarketDataSourceIdentity } from "./market-data-source-identity.js"
import { logMarketPriceEvaluation, recordStrategyMarketEvent } from "./market-data-health.js"

export function createMarketPriceErrorReporter({ logger,
  onMarketPriceError }) {
  return (details) => {
    const [rejection] = Array.isArray(details?.errors) ? details.errors : [details?.errors?.[0]]
    const expectedPostOnlyRejection = details?.errors?.length === 1 &&
      rejection?.code === "POST_ONLY_WOULD_TAKE"
    if (expectedPostOnlyRejection) {
      logger.warn?.({
        message: "Broker rejected a post-only LIMIT_MAKER order",
        symbol: details.symbol,
        orderType: "LIMIT_MAKER",
        reasonCode: "POST_ONLY_WOULD_TAKE",
        reason: "The post-only order would immediately match and take liquidity, so the broker rejected it.",
      })
      return
    }
    try {
      onMarketPriceError(details)
    } catch (error) {
      logger.error?.({
        message: "market price error handler failed",
        error,
      })
    }
  }
}

export function createBookTickerHandler({ symbol,
  sourceIdentity,
  isStopped,
  processMarketBook,
  logger,
  intakeState }) {
  return (bookTicker) => {
    if (isStopped()) {
      return toResult({ data: { skipped: true,
reason: "STOPPING" } })
    }
    intakeState.latestWebSocketBookTask = Promise.resolve()
      .then(() => processMarketBook({
        symbol,
        bookTicker: attachMarketDataSourceIdentity({
          event: bookTicker,
          sourceIdentity,
        }),
      }))
      .then((processed) => {
        if (processed?.ok !== true || processed.data?.skipped === true) {
          const log = processed?.ok === true ? logger.warn : logger.error
          log?.call(logger, {
            message: "market book processing did not accept fresh data",
            symbol,
            reason: processed?.data?.reason ?? "BOOK_TICKER_PROCESSING_FAILED",
            errors: processed?.errors ?? [],
          })
          return processed
        }
        intakeState.hasFreshWebSocketBook = true
        return processed
      })
      .catch((error) => {
        logger.error?.({
          message: "market book processing failed",
          symbol,
          error,
        })
        return toResult({ error })
      })
    return intakeState.latestWebSocketBookTask
  }
}

function getMarketPriceProcessingDuration(startedAt) {
  return Math.max(
    0,
    Math.round((globalThis.performance?.now?.() ?? Date.now()) - startedAt),
  )
}

function logMarketPriceProcessingResult({
  logger,
  symbol,
  sourcedPriceEvent,
  processed,
  executionRoutes,
  intakeState,
  now,
  durationMs,
  priceFresh,
} = {}) {
  logMarketPriceEvaluation({
    logger,
    symbol,
    priceEvent: sourcedPriceEvent,
    processed,
    executionRoutes,
    intakeState,
    now,
    durationMs,
    priceFresh,
  })
}

function updateMarketPriceIntakeAfterProcessing({
  processed,
  freshWebSocketPriceEvent,
  intakeState,
  sourcedPriceEvent,
} = {}) {
  if (processed.ok && processed.data?.skipped !== true && freshWebSocketPriceEvent) {
    intakeState.hasFreshWebSocketPrice = true
    intakeState.initialPriceSeeded = false
    intakeState.lastPriceTimestamp = sourcedPriceEvent.timestamp
    intakeState.lastPriceSource = "WEBSOCKET"
  }
}

function handleMarketPriceProcessingFailure({
  error,
  symbol,
  logger,
  intakeState,
  executionRoutes,
  now,
  sourcedPriceEvent,
  startedAt,
  reportPriceError,
} = {}) {
  const processed = { ok: false,
errors: [error] }
  logMarketPriceProcessingResult({
    logger,
    symbol,
    sourcedPriceEvent,
    processed,
    executionRoutes,
    intakeState,
    now,
    durationMs: getMarketPriceProcessingDuration(startedAt),
    priceFresh: false,
  })
  reportPriceError({ symbol,
error })
  return processed
}

async function processMarketPriceEvent({
  symbol,
  pairConfig,
  settings,
  processMarketPrice,
  reportPriceError,
  logger,
  intakeState,
  executionRoutes,
  now,
  sourcedPriceEvent,
  freshWebSocketPriceEvent,
  startedAt,
}) {
  try {
    const processed = await processMarketPrice({
      symbol,
      priceEvent: sourcedPriceEvent,
      pairConfig,
      settings,
    })
    logMarketPriceProcessingResult({
      logger,
      symbol,
      sourcedPriceEvent,
      processed,
      executionRoutes,
      intakeState,
      now,
      durationMs: getMarketPriceProcessingDuration(startedAt),
      priceFresh: freshWebSocketPriceEvent,
    })
    if (!processed.ok) {
      reportPriceError({ symbol,
errors: processed.errors })
    }
    updateMarketPriceIntakeAfterProcessing({
      processed,
      freshWebSocketPriceEvent,
      intakeState,
      sourcedPriceEvent,
    })
    return processed
  } catch (error) {
    return handleMarketPriceProcessingFailure({
      error,
      symbol,
      logger,
      intakeState,
      executionRoutes,
      now,
      sourcedPriceEvent,
      startedAt,
      reportPriceError,
    })
  }
}

export function createMarketPriceHandler({
  symbol,
  pairConfig,
  settings,
  isStopped,
  isMarketPriceFresh,
  processMarketPrice,
  reportPriceError,
  logger,
  intakeState,
  sourceIdentity,
  executionRoutes,
  now,
}) {
  return (priceEvent) => {
    if (isStopped()) {
      return toResult({ data: { skipped: true,
reason: "STOPPING" } })
    }
    const sourcedPriceEvent = attachMarketDataSourceIdentity({
      event: priceEvent,
      sourceIdentity,
    })
    let freshWebSocketPriceEvent = false
    try {
      freshWebSocketPriceEvent = isMarketPriceFresh(createMarketPrice({ priceEvent: sourcedPriceEvent }))
    } catch {
      // The trading engine reports malformed events through its normal result.
    }
    recordStrategyMarketEvent({ executionRoutes,
symbol,
intakeState,
now })
    intakeState.latestWebSocketPriceTask = processMarketPriceEvent({
      symbol,
      pairConfig,
      settings,
      processMarketPrice,
      reportPriceError,
      logger,
      intakeState,
      executionRoutes,
      now,
      sourcedPriceEvent,
      freshWebSocketPriceEvent,
      startedAt: globalThis.performance?.now?.() ?? Date.now(),
    })
    return intakeState.latestWebSocketPriceTask
  }
}
