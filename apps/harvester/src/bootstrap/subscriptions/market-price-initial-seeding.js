import { createMarketPrice } from "../../domain/market-price.js"
import { toResult } from "@coinzilla/utils"
import { attachMarketDataSourceIdentity } from "./market-data-source-identity.js"
import { resolveMarketDataBroker } from "./market-data-routing.js"
import { logMarketPriceEvaluation, recordStrategyMarketEvent } from "./market-data-health.js"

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
    throw new Error(`Unable to load initial market price for ${symbol}${details ? `: ${details}` : ""}`)
  }
  const priceEvent = attachMarketDataSourceIdentity({
    event: {
      symbol: result.data.symbol,
      price: result.data.price,
      timestamp: now(),
    },
    sourceIdentity,
  })
  const marketPrice = createMarketPrice({ priceEvent })
  if (marketPrice.symbol !== symbol) {
    throw new Error(`Initial ticker price symbol does not match enabled market ${symbol}`)
  }
  return priceEvent
}

async function processInitialMarketPrice({ context,
  reportPriceError,
  symbol,
  pairConfig,
  priceEvent,
  intakeState }) {
  recordStrategyMarketEvent({
    executionRoutes: context.executionRoutes,
    symbol,
    intakeState,
    now: context.now,
  })
  const startedAt = globalThis.performance?.now?.() ?? Date.now()
  const processed = await context.processMarketPrice({
    symbol,
    priceEvent,
    pairConfig,
    settings: context.settings,
  })
  const durationMs = Math.max(
    0,
    Math.round((globalThis.performance?.now?.() ?? Date.now()) - startedAt),
  )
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
  if (!processed.ok) {
    reportPriceError({ symbol,
errors: processed.errors })
    return
  }
  intakeState.initialPriceSeeded = true
}

export async function seedMissingInitialPrices({ context,
  reportPriceError }) {
  const { pairs, marketPriceIntake, now } = context
  const failedSymbols = []
  for (const [symbol, pairConfig] of Object.entries(pairs)) {
    if (!pairConfig.enabled) {
      continue
    }
    const intakeState = marketPriceIntake.get(symbol)
    if (!intakeState) {
      throw new Error(`Missing market-price intake state for enabled pair ${symbol}`)
    }
    if (!intakeState.marketPriceSubscriptionReady) {
      failedSymbols.push(symbol)
      continue
    }
    if (intakeState.latestWebSocketPriceTask) {
      await intakeState.latestWebSocketPriceTask
    }
    if (intakeState.hasFreshWebSocketPrice) {
      continue
    }
    try {
      const { broker, sourceIdentity } = resolveMarketDataBroker({ context,
  symbol })
      const priceEvent = await getInitialMarketPriceEvent({
        broker,
        sourceIdentity,
        symbol,
        now,
      })
      await processInitialMarketPrice({ context,
  reportPriceError,
  symbol,
  pairConfig,
  priceEvent,
  intakeState })
    } catch (error) {
      failedSymbols.push(symbol)
      context.logger.error?.({
        message: "Initial market-price seed failed; execution route remains blocked",
        symbol,
        providerInstanceId: context.marketDataSources?.[symbol] ?? context.providerInstanceId ?? null,
        error,
      })
      if (!context.allowPartialMarketData) {
        throw error
      }
    }
  }
  return failedSymbols
}
