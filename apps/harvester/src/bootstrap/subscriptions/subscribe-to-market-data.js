import { createMarketPrice } from "../../domain/market-price.js"
import { toResult } from "@coinzilla/utils"
import { HARVESTER_EVENT_NAMES } from "../../application/events/event-names.js"
import { publishLifecycleEvent } from "../../application/events/publish-lifecycle-event.js"
import {
  mapBrokerSubscriptionEstablishedData,
  mapBrokerSubscriptionFailedData,
} from "../../application/events/lifecycle-event-dtos.js"
import { isLegacyPositionReducerStrategyId, normalizeStrategyId } from "../../shared/domain/strategy-ids.js"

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


function getObservationTime(now) {
  const observedAt = typeof now === "function" ? now() : Date.now()
  return Number.isSafeInteger(observedAt) && observedAt > 0 ? observedAt : Date.now()
}

function resolveStrategyRoutes({ executionRoutes = [], symbol } = {}) {
  const strategyIds = new Set()
  for (const route of executionRoutes) {
    if (route.symbol === symbol && typeof route.strategyId === "string") {
      strategyIds.add(normalizeStrategyId({ strategyId: route.strategyId }))
    }
  }
  return [...strategyIds]
}

function getStrategyHealthState({ intakeState, strategyId } = {}) {
  intakeState.strategyHealth ??= {}
  intakeState.strategyHealth[strategyId] ??= {
    eventDelivery: {
      status: "WAITING",
      receivedCount: 0,
      lastReceivedAt: null,
      reasonCode: "NO_MARKET_EVENT_RECEIVED",
      reason: "No market event has been received for this strategy and market.",
    },
    evaluation: {
      status: "WAITING",
      count: 0,
      lastEvaluatedAt: null,
      durationMs: null,
      reasonCode: "EVALUATION_NOT_STARTED",
      reason: "Evaluation has not started because no market event has arrived.",
    },
    decision: {
      status: "WAITING",
      action: null,
      reasonCode: "EVALUATION_NOT_STARTED",
      reason: "No decision is available because this strategy has not been evaluated.",
    },
  }
  return intakeState.strategyHealth[strategyId]
}

function recordStrategyMarketEvent({ executionRoutes, symbol, intakeState, now } = {}) {
  for (const strategyId of resolveStrategyRoutes({ executionRoutes,
symbol })) {
    const state = getStrategyHealthState({ intakeState,
strategyId })
    state.eventDelivery = {
      status: "RECEIVED",
      receivedCount: state.eventDelivery.receivedCount + 1,
      lastReceivedAt: getObservationTime(now),
      reasonCode: null,
      reason: null,
    }
  }
}

function getStrategyEvaluationResult({ strategyId, processed } = {}) {
  if (isLegacyPositionReducerStrategyId(strategyId)) {
    return processed?.data?.legacyPositionReducer
  }
  return processed?.data
}

function resolveStrategyAction({ decision, hasDecision } = {}) {
  if (decision?.action) {
    return decision.action
  }
  if (Array.isArray(decision?.actions) && decision.actions.length > 0) {
    return decision.actions.map(({ side }) => side).join("+")
  }
  return hasDecision ? "NO_ACTION" : null
}

function isSafeReasonCode(value) {
  return typeof value === "string" && /^[A-Z0-9_]{1,80}$/.test(value)
}

function resolveStrategyReasonCode({ decision, strategyResult, errorCode, skipped, hasDecision } = {}) {
  const candidates = [
    decision?.reasonCode,
    decision?.reason,
    strategyResult?.reasonCode,
    strategyResult?.reason,
    errorCode,
  ]
  const reasonCode = candidates.find(isSafeReasonCode)
  if (reasonCode) {
    return reasonCode
  }
  return skipped || !hasDecision ? "STRATEGY_DECISION_NOT_REPORTED" : null
}


function isSafeStrategyReason(value) {
  return typeof value === "string" &&
    value.length > 0 &&
    value.length <= 512 &&
    /\s/.test(value) &&
    /^[A-Za-z0-9 _.,:;'()/%+=-]+$/.test(value) &&
    !/(api.?key|secret|access.?token|password|signature|authorization|cookie|credential|bearer)\s*[:=]\s*\S+|https?:\/\/|mongodb(?:\+srv)?:\/\//i.test(value)
}

function resolveStrategyReason({
  decision,
  strategyResult,
  errorCode,
  errorMessage,
  failed,
  skipped,
  hasDecision,
} = {}) {
  const candidates = [
    decision?.explanation,
    decision?.reason,
    strategyResult?.explanation,
    strategyResult?.reason,
    errorMessage,
  ]
  const reason = candidates.find(isSafeStrategyReason)
  if (reason) {
    return reason
  }
  if (failed) {
    return errorCode
      ? `Strategy evaluation failed with ${errorCode}.`
      : "Strategy evaluation failed without a classified error code."
  }
  if (skipped || !hasDecision) {
    return "Strategy evaluation was skipped because no strategy decision was returned."
  }
  return "The strategy returned a decision without a human-readable explanation."
}

function resolveStrategyEvaluationStatus({ failed, blocked, waiting, skipped, action } = {}) {
  if (failed) {
    return "FAILED"
  }
  if (blocked) {
    return "BLOCKED"
  }
  if (waiting) {
    return "WAITING"
  }
  if (skipped) {
    return "SKIPPED"
  }
  if (action === "NO_ACTION") {
    return "IDLE"
  }
  return "READY"
}

function resolveEvaluationCompletion({ failed, skipped } = {}) {
  if (failed) {
    return "FAILED"
  }
  return skipped ? "SKIPPED" : "COMPLETED"
}

function isStrategyEvaluationFailed(processed) {
  return processed?.ok !== true
}

function isStrategyEvaluationSkipped({ strategyResult, decision, hasDecision } = {}) {
  return strategyResult?.skipped === true ||
    decision?.outcome === "SKIPPED" ||
    !hasDecision
}

function isStrategyEvaluationBlocked(decision) {
  return decision?.outcome === "BLOCK" ||
    decision?.outcome === "BLOCKED" ||
    decision?.status === "BLOCKED"
}

function isStrategyEvaluationWaiting(decision) {
  return decision?.outcome === "WAIT" || decision?.status === "WAITING"
}

function resolveStrategyEvaluation({ strategyId, processed } = {}) {
  const strategyResult = getStrategyEvaluationResult({ strategyId,
processed })
  const decision = strategyResult?.decision
  const hasDecision = Boolean(decision)
  const action = resolveStrategyAction({ decision,
hasDecision })
  const failed = isStrategyEvaluationFailed(processed)
  const skipped = isStrategyEvaluationSkipped({
    strategyResult,
    decision,
    hasDecision,
  })
  const blocked = isStrategyEvaluationBlocked(decision)
  const waiting = isStrategyEvaluationWaiting(decision)
  const errorCode = processed?.errors?.[0]?.code
  const errorMessage = processed?.errors?.[0]?.message
  const status = resolveStrategyEvaluationStatus({
    failed,
    blocked,
    waiting,
    skipped,
    action,
  })
  return {
    status,
    action,
    reasonCode: resolveStrategyReasonCode({
      decision,
      strategyResult,
      errorCode,
      skipped,
      hasDecision,
    }),
    reason: resolveStrategyReason({
      decision,
      strategyResult,
      errorCode,
      errorMessage,
      failed,
      skipped,
      hasDecision,
    }),
    errorCode: isSafeReasonCode(errorCode) ? errorCode : null,
    evaluationStatus: resolveEvaluationCompletion({ failed,
skipped }),
    evaluationId: decision?.evaluationId ?? null,
    decisionId: decision?.decisionId ?? null,
  }
}

function updateStrategyMarketHealth({ state, result, priceEvent, intakeState, now, durationMs, priceFresh } = {}) {
  const previousStatus = state.decision.status
  const previousReasonCode = state.decision.reasonCode
  const previousReason = state.decision.reason
  const evaluatedAt = getObservationTime(now)
  const count = state.evaluation.count + 1
  state.evaluation = {
    status: result.evaluationStatus,
    count,
    lastEvaluatedAt: evaluatedAt,
    durationMs,
    reasonCode: result.reasonCode,
    reason: result.reason,
    errorCode: result.errorCode,
  }
  state.decision = {
    status: result.status,
    action: result.action,
    reasonCode: result.reasonCode,
    reason: result.reason,
    evaluationId: result.evaluationId,
    decisionId: result.decisionId,
  }
  state.inputSummary = {
    marketPrice: priceEvent?.price,
    priceFresh: priceFresh === true,
    bookFresh: intakeState.hasFreshWebSocketBook === true,
  }
  return { previousStatus,
previousReasonCode,
previousReason,
count }
}

function logStrategyMarketStatusTransition({
  logger,
  strategyId,
  symbol,
  result,
  previousStatus,
  previousReasonCode,
  previousReason,
  count,
  durationMs,
}) {
  if (previousStatus === result.status &&
      previousReasonCode === result.reasonCode &&
      previousReason === result.reason) {
    return
  }
  logger.info?.({
    message: "Harvester strategy market status changed",
    strategyId,
    symbol,
    status: result.status,
    action: result.action,
    reasonCode: result.reasonCode,
    reason: result.reason,
    evaluationCount: count,
    durationMs,
  })
}

function logStrategyMarketEvaluation({
  logger,
  symbol,
  strategyId,
  priceEvent,
  processed,
  intakeState,
  now,
  durationMs,
  priceFresh,
}) {
  const state = getStrategyHealthState({ intakeState,
strategyId })
  const result = resolveStrategyEvaluation({ strategyId,
processed })
  const transition = updateStrategyMarketHealth({
    state,
    result,
    priceEvent,
    intakeState,
    now,
    durationMs,
    priceFresh,
  })
  logStrategyMarketStatusTransition({
    logger,
    strategyId,
    symbol,
    result,
    ...transition,
    durationMs,
  })
  logger.debug?.({
    message: "Harvester strategy market evaluation completed",
    strategyId,
    symbol,
    status: result.status,
    action: result.action,
    reasonCode: result.reasonCode,
    reason: result.reason,
    evaluationId: result.evaluationId,
    decisionId: result.decisionId,
    evaluationCount: transition.count,
    durationMs,
  })
}

function resolveMarketPriceDecisionReason({ decision, data } = {}) {
  return [
    decision?.explanation,
    decision?.reason,
    data?.explanation,
    data?.reason,
  ].find(isSafeStrategyReason) ?? null
}

function resolveMarketPriceDecisionReasonCode({ decision, data } = {}) {
  return [
    decision?.reasonCode,
    decision?.reason,
    data?.reasonCode,
    data?.reason,
  ].find(isSafeReasonCode) ?? null
}

function logMarketPriceEvaluation({
  logger,
  symbol,
  priceEvent,
  processed,
  executionRoutes = [],
  intakeState,
  now,
  durationMs,
}) {
  for (const strategyId of resolveStrategyRoutes({ executionRoutes,
symbol })) {
    logStrategyMarketEvaluation({
      logger,
      symbol,
      strategyId,
      priceEvent,
      processed,
      intakeState,
      now,
      durationMs,
    })
  }
  if (!processed?.ok) {
    return
  }
  const { decision } = processed.data ?? {}
  const action = resolveStrategyAction({ decision,
hasDecision: true })
  const reasonCode = resolveMarketPriceDecisionReasonCode({
    decision,
    data: processed.data,
  })
  const reason = resolveMarketPriceDecisionReason({
    decision,
    data: processed.data,
  })
  logger.debug?.({
    message: "Market price evaluated",
    symbol,
    price: priceEvent?.price,
    action,
    reasonCode,
    reason,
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

function updateMarketPriceIntakeAfterProcessing({ processed, freshWebSocketPriceEvent, intakeState } = {}) {
  if (processed.ok && freshWebSocketPriceEvent) {
    intakeState.hasFreshWebSocketPrice = true
    intakeState.initialPriceSeeded = false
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
