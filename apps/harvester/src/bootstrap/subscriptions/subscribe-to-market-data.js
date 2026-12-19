import { createMarketPrice } from "../../domain/market-price.js"
import { MarketStreamHealth } from "@coinzilla/entities"
import { isMarketStreamHealthBlocking } from "../../domain/market/is-market-stream-health-blocking.js"
import { toResult } from "@coinzilla/utils"
import { HARVESTER_EVENT_NAMES } from "../../application/events/event-names.js"
import { publishLifecycleEvent } from "../../application/events/publish-lifecycle-event.js"
import {
  mapBrokerSubscriptionEstablishedData,
  mapBrokerSubscriptionFailedData,
} from "../../application/events/lifecycle-event-dtos.js"

function logSystem({ logger,
  ...data }) {
  if (typeof logger?.system === "function") {
    logger.system(data)
    return
  }
  logger?.info?.(data)
}

function resolveMarketDataIdentityField({
  value,
  expectedValue,
  field,
  allowedValues,
}) {
  const resolved = value ?? expectedValue
  if (typeof resolved !== "string" || !resolved.trim()) {
    throw new TypeError(`Market-data broker must expose a ${field}`)
  }
  if (expectedValue && resolved !== expectedValue) {
    throw new Error(`Market-data route expected ${field} ${expectedValue}, received ${resolved}`)
  }
  if (allowedValues && !allowedValues.includes(resolved)) {
    throw new TypeError("Market-data broker must expose a LIVE or TESTNET environment")
  }
  return resolved
}

function resolveMarketDataSourceIdentity({
  broker,
  expectedProviderInstanceId,
  expectedProviderType,
  expectedAccountId,
  expectedEnvironment,
}) {
  const hasExpectedIdentity = Boolean(
    expectedProviderInstanceId && expectedProviderType && expectedEnvironment,
  )
  const hasBrokerIdentity = Boolean(
    broker.providerInstanceId && broker.providerType && broker.environment,
  )
  if (!hasExpectedIdentity && !hasBrokerIdentity) {
    return undefined
  }
  const providerInstanceId = resolveMarketDataIdentityField({
    value: broker.providerInstanceId,
    expectedValue: expectedProviderInstanceId,
    field: "providerInstanceId",
  })
  const providerType = resolveMarketDataIdentityField({
    value: broker.providerType,
    expectedValue: expectedProviderType,
    field: "providerType",
  })
  const environment = resolveMarketDataIdentityField({
    value: broker.environment,
    expectedValue: expectedEnvironment,
    field: "environment",
    allowedValues: ["live", "testnet"],
  })
  const accountId = broker.accountId ?? expectedAccountId ?? null
  if (
    expectedAccountId !== undefined &&
    accountId !== expectedAccountId
  ) {
    throw new Error("Market-data route account identity does not match the selected provider")
  }
  if (accountId !== null && (typeof accountId !== "string" || !accountId.trim())) {
    throw new TypeError("Market-data broker accountId must be a non-empty string or null")
  }
  return Object.freeze({
    providerInstanceId,
    providerType,
    accountId,
    environment,
  })
}

function attachMarketDataSourceIdentity({ event, sourceIdentity }) {
  if (!sourceIdentity) {
    return event
  }
  for (const field of ["providerInstanceId", "providerType", "accountId", "environment"]) {
    if (event[field] !== undefined && event[field] !== sourceIdentity[field]) {
      throw new Error(`Market-data event ${field} does not match its subscribed provider source`)
    }
  }
  return Object.freeze({
    ...event,
    ...sourceIdentity,
  })
}


function logMarketPriceEvaluation({ logger,
  symbol,
  priceEvent,
  processed }) {
  if (!processed?.ok) {
    return
  }
  const { decision } = processed.data ?? {}
  const action = decision?.action ??
    (decision?.actions?.length
      ? decision.actions.map(({ side }) => side).join("+")
      : "NO_ACTION")
  logger.debug?.({
    message: "Market price evaluated",
    symbol,
    price: priceEvent?.price,
    action,
  })
}

function createMarketPriceErrorReporter({ logger,
  onMarketPriceError }) {
  return (details) => {
    const [rejection] = Array.isArray(details?.errors) ? details.errors : [details?.errors?.[0]]
    const expectedPostOnlyRejection = details?.errors?.length === 1 &&
      rejection?.code === "POST_ONLY_WOULD_TAKE"
    if (expectedPostOnlyRejection) {
      logger.warn?.({
        message: "Binance rejected a post-only LIMIT_MAKER order",
        symbol: details.symbol,
        orderType: "LIMIT_MAKER",
        reason: "WOULD_IMMEDIATELY_MATCH",
        brokerMessage: rejection.message,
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

function createBookTickerHandler({ symbol,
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

function isFreshWebSocketPriceEvent({ isMarketPriceFresh, priceEvent } = {}) {
  try {
    return isMarketPriceFresh(createMarketPrice({ priceEvent }))
  } catch {
    // The trading engine reports malformed events through its normal result.
    return false
  }
}

function createMarketPriceProcessingTask({
  symbol,
  priceEvent,
  pairConfig,
  settings,
  processMarketPrice,
  reportPriceError,
  logger,
  intakeState,
  freshWebSocketPriceEvent,
}) {
  return Promise.resolve()
    .then(() => processMarketPrice({
      symbol,
      priceEvent,
      pairConfig,
      settings,
    }))
    .then((processed) => {
      if (!processed.ok) {
        reportPriceError({
          symbol,
          errors: processed.errors,
        })
        return processed
      }
      if (freshWebSocketPriceEvent) {
        intakeState.hasFreshWebSocketPrice = true
        intakeState.initialPriceSeeded = false
      }
      logMarketPriceEvaluation({
        logger,
        symbol,
        priceEvent,
        processed,
      })
      return processed
    })
    .catch((error) => {
      reportPriceError({
        symbol,
        error,
      })
      return {
        ok: false,
        errors: [error],
      }
    })
}

function resolveMarketStreamHealthCapabilityStatus({ broker } = {}) {
  const capabilities = broker?.capabilities
  if (capabilities === null || capabilities === undefined) {
    return "UNKNOWN"
  }
  try {
    if (typeof capabilities.getStatus === "function") {
      return capabilities.getStatus({ type: "OBSERVE_MARKET_STREAM_HEALTH" }) ?? "UNKNOWN"
    }
    const declaration = Array.isArray(capabilities.capabilities)
      ? capabilities.capabilities.find(({ type }) => type === "OBSERVE_MARKET_STREAM_HEALTH")
      : undefined
    return declaration?.status ?? "UNKNOWN"
  } catch {
    return "UNKNOWN"
  }
}

function isMarketStreamHealthBlocked({ intakeState } = {}) {
  return isMarketStreamHealthBlocking({
    capabilityStatus: intakeState?.marketStreamHealthCapabilityStatus,
    healthStatus: intakeState?.marketStreamHealthSnapshot?.status,
  })
}

function createMarketPriceHandler({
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
  marketStreamHealthCapabilityStatus,
  tradingEnabled,
}) {
  intakeState.marketStreamHealthCapabilityStatus = marketStreamHealthCapabilityStatus ?? null
  return (priceEvent) => {
    if (isStopped()) {
      return toResult({
        data: {
          skipped: true,
          reason: "STOPPING",
        },
      })
    }
    const sourcedPriceEvent = attachMarketDataSourceIdentity({
      event: priceEvent,
      sourceIdentity,
    })
    const healthStatus = intakeState.marketStreamHealthSnapshot?.status
    if (tradingEnabled !== false && isMarketStreamHealthBlocked({ intakeState })) {
      return toResult({
        data: {
          skipped: true,
          reason: "MARKET_PRICE_STREAM_UNHEALTHY",
          healthStatus,
        },
      })
    }
    const freshWebSocketPriceEvent = isFreshWebSocketPriceEvent({
      isMarketPriceFresh,
      priceEvent: sourcedPriceEvent,
    })
    intakeState.latestWebSocketPriceTask = createMarketPriceProcessingTask({
      symbol,
      priceEvent: sourcedPriceEvent,
      pairConfig,
      settings,
      processMarketPrice,
      reportPriceError,
      logger,
      intakeState,
      freshWebSocketPriceEvent,
    })
    return intakeState.latestWebSocketPriceTask
  }
}

function publishSubscriptionFailure({
  eventPublisher,
  brokerName,
  symbol,
  error,
}) {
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
  intakeState,
  eventPublisher,
  brokerName }) {
  try {
    return await broker.subscribeForPrices({
      symbol,
      onPrice: handler,
      onHealth: (snapshot) => {
        try {
          const health = snapshot instanceof MarketStreamHealth
            ? snapshot
            : new MarketStreamHealth(snapshot)
          if (health.symbol !== symbol.trim().toUpperCase()) {
            return
          }
          intakeState.marketStreamHealthSnapshot = Object.freeze(health.value)
        } catch {
          // Invalid provider evidence leaves the supported route fail-closed.
        }
      },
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
  intakeState.marketStreamHealthSnapshot = null
  intakeState.marketStreamHealthCapabilityStatus = null
  intakeState.latestWebSocketPriceTask = null
  marketPriceIntake.set(symbol, intakeState)
  return intakeState
}

function createMarketPriceIntakeHandler({
  broker,
  symbol,
  pairConfig,
  settings,
  processMarketPrice,
  isMarketPriceFresh,
  isStopped,
  reportPriceError,
  logger,
  sourceIdentity,
  tradingEnabled,
  marketPriceIntake,
}) {
  const intakeState = resetMarketPriceIntakeState({
    marketPriceIntake,
    symbol,
  })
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
    marketStreamHealthCapabilityStatus: resolveMarketStreamHealthCapabilityStatus({ broker }),
    tradingEnabled,
  })
  return { intakeState, handler }
}

async function subscribeToMarketPrice({
  broker,
  providerInstanceId,
  sourceIdentity,
  brokerName,
  eventPublisher,
  logger,
  tradingEnabled,
  symbol,
  pairConfig,
  settings,
  processMarketPrice,
  isMarketPriceFresh,
  isStopped,
  reportPriceError,
  subscriptions,
  marketPriceIntake,
}) {
  const { intakeState, handler } = createMarketPriceIntakeHandler({
    broker,
    symbol,
    pairConfig,
    settings,
    processMarketPrice,
    isMarketPriceFresh,
    isStopped,
    reportPriceError,
    logger,
    sourceIdentity,
    tradingEnabled,
    marketPriceIntake,
  })
  const result = await requestMarketPriceSubscription({
    broker,
    symbol,
    handler,
    intakeState,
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
  intakeState.marketStreamHealthSnapshot = null
  intakeState.marketStreamHealthCapabilityStatus = null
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

async function subscribeToEnabledMarkets({ context, reportPriceError }) {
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


function assertAllMarketSubscriptions({ enabledSymbols,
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
  if (context.tradingEnabled !== false && isMarketStreamHealthBlocked({ intakeState })) {
    return
  }
  const processed = await context.processMarketPrice({
    symbol,
    priceEvent,
    pairConfig,
    settings: context.settings,
  })
  if (!processed.ok) {
    reportPriceError({ symbol,
      errors: processed.errors })
    return
  }
  intakeState.initialPriceSeeded = true
  logMarketPriceEvaluation({
    logger: context.logger,
    symbol,
    priceEvent,
    processed,
  })
}

async function seedMissingInitialPrices({ context,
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
    allowPartialMarketData = false,
  } = options
  return {
    broker,
    getMarketDataBroker,
    marketDataSources,
    marketDataProviderTypes,
    marketDataProviderIdentities,
    marketDataEnvironment,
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
