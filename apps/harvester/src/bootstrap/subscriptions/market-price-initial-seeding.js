import { createMarketPrice } from "../../domain/market-price.js"
import { SystemCustomError,
  toResult } from "@coinzilla/utils"
import { attachMarketDataSourceIdentity } from "./market-data-source-identity.js"
import { resolveMarketDataBroker } from "./market-data-routing.js"
import { logMarketPriceEvaluation,
  recordStrategyMarketEvent } from "./market-data-health.js"

const MARKET_PRICE_SEED_ERROR_CODES = Object.freeze({
  INTAKE_STATE_MISSING: "HARVESTER_MARKET_PRICE_INTAKE_STATE_MISSING",
  INITIAL_PRICE_UNAVAILABLE: "HARVESTER_INITIAL_MARKET_PRICE_UNAVAILABLE",
  INITIAL_PRICE_SYMBOL_MISMATCH: "HARVESTER_INITIAL_MARKET_PRICE_SYMBOL_MISMATCH",
  INITIAL_PRICE_PROCESSING_NOT_ACCEPTED: "HARVESTER_INITIAL_MARKET_PRICE_PROCESSING_NOT_ACCEPTED",
})

class MarketPriceSeedError extends SystemCustomError {
  constructor({ message,
    code,
    symbol,
    cause } = {}) {
    super(message, {
      code,
      context: { symbol },
      ...(cause === undefined ? {} : { cause }),
    })
    this.name = "MarketPriceSeedError"
  }
}


async function getInitialMarketPriceEvent({ broker,
  sourceIdentity,
  symbol,
  now }) {
  let result
  try {
    result = await broker.getPrices({ symbol })
  } catch (error) {
    result = toResult({ error })
  }
  if (!result?.ok || !result.data) {
    const details = result?.errors?.map((error) => error?.message ?? String(error)).join("; ")
    throw new MarketPriceSeedError({
      message: `Unable to load initial market price for ${symbol}${details ? `: ${details}` : ""}`,
      code: MARKET_PRICE_SEED_ERROR_CODES.INITIAL_PRICE_UNAVAILABLE,
      symbol,
      cause: result?.errors?.[0],
    })
  }
  const priceEvent = attachMarketDataSourceIdentity({
    event: { symbol: result.data.symbol,
      price: result.data.price,
      timestamp: now() },
    sourceIdentity,
  })
  const marketPrice = createMarketPrice({ priceEvent })
  if (marketPrice.symbol !== symbol) {
    throw new MarketPriceSeedError({
      message: `Initial ticker price symbol does not match enabled market ${symbol}`,
      code: MARKET_PRICE_SEED_ERROR_CODES.INITIAL_PRICE_SYMBOL_MISMATCH,
      symbol,
    })
  }
  return priceEvent
}

function createInitialPriceProcessingErrors({ processed, symbol } = {}) {
  if (processed?.errors?.length) {
    return processed.errors
  }
  const skipped = processed?.ok === true && processed.data?.skipped === true
  const message = skipped
    ? `Initial market-price processing was skipped for ${symbol}: ${processed.data.reason ?? "the engine did not accept the event"}`
    : `Initial market-price processing did not confirm acceptance for ${symbol}`
  return [new MarketPriceSeedError({
    message,
    code: MARKET_PRICE_SEED_ERROR_CODES.INITIAL_PRICE_PROCESSING_NOT_ACCEPTED,
    symbol,
  })]
}

async function processInitialMarketPrice({ context,
  reportPriceError,
  symbol,
  pairConfig,
  priceEvent,
  intakeState }) {
  recordStrategyMarketEvent({ executionRoutes: context.executionRoutes,
    symbol,
    intakeState,
    now: context.now })
  const startedAt = globalThis.performance?.now?.() ?? Date.now()
  const processed = await context.processMarketPrice({ symbol,
    priceEvent,
    pairConfig,
    settings: context.settings })
  const durationMs = Math.max(0, Math.round((globalThis.performance?.now?.() ?? Date.now()) - startedAt))
  logMarketPriceEvaluation({
    logger: context.logger,
    symbol,
    priceEvent,
    processed,
    executionRoutes: context.executionRoutes,
    intakeState,
    now: context.now,
    durationMs,
    priceFresh: true,
  })
  if (processed?.ok !== true || processed.data?.skipped === true) {
    reportPriceError({
      symbol,
      errors: createInitialPriceProcessingErrors({
        processed,
        symbol,
      }),
    })
    return false
  }
  intakeState.initialPriceSeeded = true
  intakeState.lastPriceTimestamp = priceEvent.timestamp
  intakeState.lastPriceSource = "INITIAL_SEED"
  return true
}

function reportMissingMarketIntakeState({ context,
  symbol }) {
  const error = new MarketPriceSeedError({
    message: `Missing market-price intake state for enabled pair ${symbol}`,
    code: MARKET_PRICE_SEED_ERROR_CODES.INTAKE_STATE_MISSING,
    symbol,
  })
  if (!context.allowPartialMarketData) {
    throw error
  }
  context.logger.error?.({
    message: "Initial market-price seed cannot start without market intake state; execution route remains blocked",
    symbol,
    error,
  })
  return false
}

async function seedMarketPair({ context,
  reportPriceError,
  symbol,
  pairConfig,
  intakeState,
  now }) {
  if (!intakeState.marketPriceSubscriptionReady) {
    return false
  }
  if (intakeState.latestWebSocketPriceTask) {
    await intakeState.latestWebSocketPriceTask
  }
  if (intakeState.hasFreshWebSocketPrice) {
    return true
  }
  try {
    const { broker,
      sourceIdentity } = resolveMarketDataBroker({ context,
      symbol })
    const priceEvent = await getInitialMarketPriceEvent({ broker,
      sourceIdentity,
      symbol,
      now })
    return await processInitialMarketPrice({ context,
      reportPriceError,
      symbol,
      pairConfig,
      priceEvent,
      intakeState })
  } catch (error) {
    context.logger.error?.({
      message: "Initial market-price seed failed; execution route remains blocked",
      symbol,
      providerInstanceId: context.marketDataSources?.[symbol] ?? context.providerInstanceId ?? null,
      error,
    })
    if (!context.allowPartialMarketData) {
      throw error
    }
    return false
  }
}

export async function seedMissingInitialPrices({ context,
  reportPriceError }) {
  const { pairs,
    marketPriceIntake,
    now } = context
  const failedSymbols = []
  for (const [symbol, pairConfig] of Object.entries(pairs)) {
    if (!pairConfig.enabled) {
      continue
    }
    const intakeState = marketPriceIntake.get(symbol)
    const seeded = intakeState
      ? await seedMarketPair({ context,
        reportPriceError,
        symbol,
        pairConfig,
        intakeState,
        now })
      : reportMissingMarketIntakeState({ context,
        symbol })
    if (!seeded) {
      failedSymbols.push(symbol)
    }
  }
  return failedSymbols
}
