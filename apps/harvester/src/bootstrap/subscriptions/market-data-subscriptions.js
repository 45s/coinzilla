import { toResult } from "@coinzilla/utils"
import { HARVESTER_EVENT_NAMES } from "../../application/events/event-names.js"
import { publishLifecycleEvent } from "../../application/events/publish-lifecycle-event.js"
import {
  mapBrokerSubscriptionEstablishedData,
  mapBrokerSubscriptionFailedData,
} from "../../application/events/lifecycle-event-dtos.js"
import { attachMarketDataSourceIdentity, resolveMarketDataSourceIdentity } from "./market-data-source-identity.js"
import { createBookTickerHandler, createMarketPriceHandler } from "./market-price-intake.js"
import { logSystem } from "./market-data-logging.js"

function publishSubscriptionFailure({ eventPublisher,
  brokerName,
  symbol,
  error }) {
  publishLifecycleEvent({
    eventPublisher,
    eventName: HARVESTER_EVENT_NAMES.BROKER_SUBSCRIPTION_FAILED,
    dataResult: mapBrokerSubscriptionFailedData({
      broker: brokerName,
      stream: "market-price",
      market: symbol,
      error,
    }),
  })
}

function getSubscriptionFailure({ result,
  symbol,
  streamLabel }) {
  const details = result?.errors?.map((error) => error?.message ?? String(error)).join("; ")
  return new Error(
    `Unable to subscribe to ${streamLabel} for ${symbol}${details ? `: ${details}` : ""}`,
  )
}

async function subscribeToBookTicker({
  broker,
  providerInstanceId,
  sourceIdentity,
  symbol,
  logger,
  isStopped,
  processMarketBook,
  bookSubscriptions,
  marketPriceIntake,
}) {
  const intakeState = marketPriceIntake.get(symbol) ?? {}
  intakeState.bookSubscriptionReady = false
  intakeState.hasFreshWebSocketBook = false
  intakeState.bookSourceIdentity = null
  marketPriceIntake.set(symbol, intakeState)
  let result
  try {
    result = await broker.subscribeForBookTicker({
      symbol,
      onBookTicker: createBookTickerHandler({
        symbol,
        sourceIdentity,
        isStopped,
        processMarketBook,
        logger,
        intakeState,
      }),
    })
  } catch (error) {
    result = toResult({ error })
  }
  if (!result?.ok || typeof result.data?.unsubscribe !== "function") {
    const details = result?.errors?.map((error) => error?.message ?? String(error)).join("; ")
    throw new Error(`Unable to subscribe to book ticker for ${symbol}${details ? `: ${details}` : ""}`)
  }
  bookSubscriptions.push({
    symbol,
    unsubscribe: result.data.unsubscribe,
  })
  intakeState.bookSubscriptionReady = true
  intakeState.bookSourceIdentity = sourceIdentity
  logSystem({
    logger,
    message: "Book ticker subscribed",
    providerInstanceId: providerInstanceId ?? null,
    symbol,
    stream: result.data.stream ?? null,
  })
}

async function requestMarketPriceSubscription({ broker,
  symbol,
  handler,
  eventPublisher,
  brokerName }) {
  try {
    return await broker.subscribeForPrices({
      symbol,
      onPrice: handler,
    })
  } catch (error) {
    publishSubscriptionFailure({ eventPublisher,
      brokerName,
      symbol,
      error })
    throw error
  }
}

function validateMarketPriceSubscription({ result,
  eventPublisher,
  brokerName,
  symbol }) {
  if (result?.ok && typeof result.data?.unsubscribe === "function") {
    return result.data
  }
  const error = getSubscriptionFailure({
    result,
    symbol,
    streamLabel: "market prices",
  })
  publishSubscriptionFailure({ eventPublisher,
    brokerName,
    symbol,
    error })
  throw error
}

function registerMarketPriceSubscription({ data,
  logger,
  symbol,
  subscriptions,
  intakeState }) {
  publishLifecycleEvent({
    eventPublisher: data.eventPublisher,
    eventName: HARVESTER_EVENT_NAMES.BROKER_SUBSCRIPTION_ESTABLISHED,
    dataResult: mapBrokerSubscriptionEstablishedData({
      broker: data.brokerName,
      stream: "market-price",
      market: symbol,
    }),
  })
  subscriptions.push({
    symbol,
    unsubscribe: data.unsubscribe,
  })
  intakeState.marketPriceSubscriptionReady = true
  intakeState.marketPriceSourceIdentity = data.sourceIdentity ?? null
  logSystem({
    logger,
    message: "Market data subscribed",
    providerInstanceId: data.providerInstanceId ?? null,
    symbol,
    stream: data.stream ?? null,
  })
}

function resetMarketPriceIntakeState({ marketPriceIntake, symbol } = {}) {
  const intakeState = marketPriceIntake.get(symbol) ?? {}
  intakeState.hasFreshWebSocketPrice = false
  intakeState.initialPriceSeeded = false
  intakeState.marketPriceSourceIdentity = null
  intakeState.latestWebSocketPriceTask = null
  marketPriceIntake.set(symbol, intakeState)
  return intakeState
}

async function createAndRegisterMarketPriceSubscription({
  broker,
  symbol,
  handler,
  eventPublisher,
  brokerName,
  providerInstanceId,
  sourceIdentity,
  logger,
  subscriptions,
  intakeState,
} = {}) {
  const result = await requestMarketPriceSubscription({
    broker,
    symbol,
    handler,
    eventPublisher,
    brokerName,
  })
  const data = validateMarketPriceSubscription({
    result,
    eventPublisher,
    brokerName,
    symbol,
  })
  registerMarketPriceSubscription({
    data: {
      ...data,
      eventPublisher,
      brokerName,
      providerInstanceId,
      sourceIdentity,
    },
    logger,
    symbol,
    subscriptions,
    intakeState,
  })
}

async function subscribeToMarketPrice({
  broker,
  providerInstanceId,
  sourceIdentity,
  brokerName,
  eventPublisher,
  logger,
  symbol,
  pairConfig,
  settings,
  processMarketPrice,
  isMarketPriceFresh,
  isStopped,
  reportPriceError,
  subscriptions,
  marketPriceIntake,
  executionRoutes,
  now,
}) {
  const intakeState = resetMarketPriceIntakeState({ marketPriceIntake,
symbol })
  const handler = createMarketPriceHandler({
    symbol,
    pairConfig,
    settings,
    processMarketPrice,
    isMarketPriceFresh,
    isStopped,
    reportPriceError,
    logger,
    intakeState,
    sourceIdentity,
    executionRoutes,
    now,
  })
  await createAndRegisterMarketPriceSubscription({
    broker,
    symbol,
    handler,
    eventPublisher,
    brokerName,
    providerInstanceId,
    sourceIdentity,
    logger,
    subscriptions,
    intakeState,
  })
}

function assertConfiguredMarketDataSourceIdentity({
  symbol,
  sourceIdentity,
  configuredIdentity,
}) {
  if (!configuredIdentity) {
    return
  }
  if (
    !sourceIdentity ||
    sourceIdentity.accountId !== configuredIdentity.accountId ||
    sourceIdentity.environment !== configuredIdentity.environment
  ) {
    throw new Error(`Market-data source identity for ${symbol} does not match its configured account/environment`)
  }
}

function resolveExpectedMarketDataIdentity({ context, symbol, configuredIdentity }) {
  return {
    expectedProviderInstanceId: configuredIdentity?.providerInstanceId
      ?? context.marketDataSources?.[symbol]
      ?? context.providerInstanceId,
    expectedProviderType: configuredIdentity?.providerType
      ?? context.marketDataProviderTypes?.[symbol]
      ?? context.brokerName,
    expectedAccountId: configuredIdentity?.accountId,
    expectedEnvironment: configuredIdentity?.environment ?? context.marketDataEnvironment,
  }
}

function resolveMarketDataBrokerInstance({
    context,
    symbol,
  }) {
  if (typeof context.getMarketDataBroker === "function") {
    return context.getMarketDataBroker({ symbol })
  }
  return context.broker
}

function resolveMarketDataBroker({
      context,
      symbol,
    }) {
  const broker = resolveMarketDataBrokerInstance({
    context,
    symbol,
  })
  if (!broker || typeof broker !== "object") {
    throw new TypeError(`No market-data broker is available for ${symbol}`)
  }
  const configuredIdentity = context.marketDataProviderIdentities?.[symbol]
  const expectedIdentity = resolveExpectedMarketDataIdentity({
    context,
    symbol,
    configuredIdentity,
  })
  const sourceIdentity = resolveMarketDataSourceIdentity({
    broker,
    ...expectedIdentity,
  })
  assertConfiguredMarketDataSourceIdentity({
    symbol,
    sourceIdentity,
    configuredIdentity,
  })
  return {
    broker,
    sourceIdentity,
  }
}

function getMarketDataRouteIdentity({
    context,
    symbol,
    resolvedSource,
  }) {
  return {
    providerInstanceId: resolvedSource?.sourceIdentity?.providerInstanceId
      ?? context.marketDataSources?.[symbol]
      ?? context.providerInstanceId,
    brokerName: resolvedSource?.sourceIdentity?.providerType
      ?? context.marketDataProviderTypes?.[symbol]
      ?? context.brokerName,
  }
}

async function subscribeMarketDataStreams({
  context,
  symbol,
  pairConfig,
  reportPriceError,
  resolvedSource,
  providerInstanceId,
  brokerName,
  initialError,
}) {
  let symbolError = initialError
  if (resolvedSource && context.tradingEnabled) {
    try {
      await subscribeToBookTicker({
        broker: resolvedSource.broker,
        providerInstanceId,
        sourceIdentity: resolvedSource.sourceIdentity,
        symbol,
        logger: context.logger,
        isStopped: context.isStopped,
        processMarketBook: context.processMarketBook,
        bookSubscriptions: context.bookSubscriptions,
        marketPriceIntake: context.marketPriceIntake,
      })
    } catch (error) {
      symbolError ??= error
    }
  }
  if (resolvedSource) {
    try {
      await subscribeToMarketPrice({
        ...context,
        broker: resolvedSource.broker,
        providerInstanceId,
        sourceIdentity: resolvedSource.sourceIdentity,
        brokerName,
        symbol,
        pairConfig,
        reportPriceError,
      })
    } catch (error) {
      symbolError ??= error
    }
  }
  return symbolError
}

function reportMarketDataRouteFailure({ context, symbol, providerInstanceId, brokerName, error }) {
  if (!error) {
    return
  }
  context.logger.error?.({
    message: "Market-data source subscription failed; execution route remains blocked",
    symbol,
    providerInstanceId: providerInstanceId ?? null,
    broker: brokerName ?? null,
    error,
  })
}

async function subscribeToEnabledMarket({
  context,
  symbol,
  pairConfig,
  reportPriceError,
}) {
  const intakeState = context.marketPriceIntake.get(symbol) ?? {}
  intakeState.marketPriceSubscriptionReady = false
  intakeState.bookSubscriptionReady = false
  intakeState.hasFreshWebSocketPrice = false
  intakeState.hasFreshWebSocketBook = false
  intakeState.initialPriceSeeded = false
  intakeState.marketPriceSourceIdentity = null
  intakeState.bookSourceIdentity = null
  context.marketPriceIntake.set(symbol, intakeState)
  let resolvedSource
  let initialError
  try {
    resolvedSource = resolveMarketDataBroker({
      context,
      symbol,
    })
  } catch (error) {
    initialError = error
  }
  const routeIdentity = getMarketDataRouteIdentity({
    context,
    symbol,
    resolvedSource,
  })
  const symbolError = await subscribeMarketDataStreams({
    context,
    symbol,
    pairConfig,
    reportPriceError,
    resolvedSource,
    ...routeIdentity,
    initialError,
  })
  reportMarketDataRouteFailure({
    context,
    symbol,
    ...routeIdentity,
    error: symbolError,
  })
  return symbolError
}

export async function subscribeToEnabledMarkets({ context, reportPriceError }) {
  const failedSymbols = []
  for (const [symbol, pairConfig] of Object.entries(context.pairs)) {
    if (!pairConfig.enabled) {
      continue
    }
    const symbolError = await subscribeToEnabledMarket({
      context,
      symbol,
      pairConfig,
      reportPriceError,
    })
    if (!symbolError) {
      continue
    }
    failedSymbols.push(symbol)
    if (!context.allowPartialMarketData) {
      throw symbolError
    }
  }
  return failedSymbols
}

export function assertAllMarketSubscriptions({ enabledSymbols,
  subscriptions,
  allowPartialMarketData }) {
  const subscribedSymbols = subscriptions.map(({ symbol }) => symbol)
  const missingSubscriptions = enabledSymbols.filter((symbol) => !subscribedSymbols.includes(symbol))
  if (missingSubscriptions.length > 0 && !allowPartialMarketData) {
    throw new Error(
      `Harvester startup did not establish market-price subscriptions for every enabled pair: ${missingSubscriptions.join(", ")}`,
    )
  }
  return { subscribedSymbols,
  missingSubscriptions }
}
