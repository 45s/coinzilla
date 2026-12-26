import { logSystem } from "./market-data-logging.js"
import { createMarketPriceErrorReporter } from "./market-price-intake.js"
import { assertAllMarketSubscriptions, subscribeToEnabledMarkets } from "./market-data-subscriptions.js"
import { seedMissingInitialPrices } from "./market-price-initial-seeding.js"
function createMarketDataSubscriptionContext(options) {
  const {
    broker,
    providerInstanceId,
    brokerName,
    eventPublisher,
    logger,
    tradingEnabled,
    pairs,
    settings,
    processMarketPrice,
    processMarketBook,
    isMarketPriceFresh,
    now,
    isStopped,
    subscriptions,
    bookSubscriptions,
    marketPriceIntake,
    getMarketDataBroker,
    marketDataSources,
    marketDataProviderTypes,
    marketDataProviderIdentities,
    marketDataEnvironment,
    executionRoutes = [],
    allowPartialMarketData = false,
  } = options
  return {
    broker,
    getMarketDataBroker,
    marketDataSources,
    marketDataProviderTypes,
    marketDataProviderIdentities,
    marketDataEnvironment,
    executionRoutes,
    allowPartialMarketData,
    providerInstanceId,
    brokerName,
    eventPublisher,
    logger,
    tradingEnabled,
    pairs,
    settings,
    processMarketPrice,
    processMarketBook,
    isMarketPriceFresh,
    now,
    isStopped,
    subscriptions,
    bookSubscriptions,
    marketPriceIntake,
  }
}

function logMarketDataSubscriptionsReady({
  logger,
  providerInstanceId,
  enabledSymbols,
  subscribedSymbols,
  failedSymbols = [],
}) {
  logSystem({
    logger,
    message: "Market data subscriptions ready",
    providerInstanceId: providerInstanceId ?? null,
    enabledSymbols,
    subscribedSymbols,
    failedSymbols,
  })
}

async function establishMarketDataSubscriptions({ context,
  reportPriceError }) {
  const enabledSymbols = Object.entries(context.pairs)
    .filter(([, pairConfig]) => pairConfig.enabled)
    .map(([symbol]) => symbol)

  // Establish every enabled market stream before requesting any missing
  // initial ticker snapshot through Binance WebSocket API ticker.price.
  // A slow first request must never prevent later markets receiving prices.
  const subscriptionFailures = await subscribeToEnabledMarkets({
    context,
    reportPriceError,
  })
  const { subscribedSymbols, missingSubscriptions } = assertAllMarketSubscriptions({
    enabledSymbols,
    subscriptions: context.subscriptions,
    allowPartialMarketData: context.allowPartialMarketData,
  })
  const initialPriceFailures = context.tradingEnabled
    ? await seedMissingInitialPrices({ context,
  reportPriceError })
    : []
  const failedSymbols = [...new Set([
    ...subscriptionFailures,
    ...missingSubscriptions,
    ...initialPriceFailures,
  ])]
  logMarketDataSubscriptionsReady({
    logger: context.logger,
    providerInstanceId: context.providerInstanceId,
    enabledSymbols,
    subscribedSymbols,
    failedSymbols,
  })

  return Object.freeze({
    ok: failedSymbols.length === 0,
    failedSymbols: Object.freeze(failedSymbols),
    subscriptions: context.subscriptions,
    bookSubscriptions: context.bookSubscriptions,
    marketPriceIntake: context.marketPriceIntake,
  })
}

/**
 * Establish market/book subscriptions for every enabled pair, then seed missing
 * first prices only after all WebSocket streams are active.
 */
export async function subscribeToMarketData(options = {}) {
  const context = createMarketDataSubscriptionContext(options)
  const reportPriceError = createMarketPriceErrorReporter({
    logger: context.logger,
    onMarketPriceError: options.onMarketPriceError,
  })
  return establishMarketDataSubscriptions({
    context,
    reportPriceError,
  })
}
