import {
  describeSafeDatabaseProviderCauseChain,
  findSafeDatabaseProviderContext,
} from "../database/safe-database-provider-diagnostics.js"

const REQUEST_FAILURE_LOG_INTERVAL_MS = 60_000
const MAX_RETAINED_REQUEST_FAILURES = 1_000
const requestFailureLogStates = new WeakMap()
const defaultRequestFailureLogState = new Map()

function getRequestFailureLogState(logger) {
  if (!logger || (typeof logger !== "object" && typeof logger !== "function")) {
    return defaultRequestFailureLogState
  }
  let state = requestFailureLogStates.get(logger)
  if (!state) {
    state = new Map()
    requestFailureLogStates.set(logger, state)
  }
  return state
}

function createRequestRouteKey({ method, route } = {}) {
  return JSON.stringify([method ?? null, route ?? null])
}

function createRequestFailureKey({ method, route, operation, entry } = {}) {
  return JSON.stringify([
    method ?? null,
    route ?? null,
    operation ?? null,
    entry.errorCode,
    entry.providerOperation ?? null,
    entry.providerCollection ?? null,
    entry.providerTable ?? null,
    entry.providerCauseChain,
  ])
}

function reportRateLimitedRequestFailure({ logger, entry, method, route, operation } = {}) {
  const state = getRequestFailureLogState(logger)
  const key = createRequestFailureKey({
    method,
    route,
    operation,
    entry,
  })
  const previous = state.get(key)
  const timestamp = Date.now()
  if (previous && timestamp - previous.lastLoggedAt < REQUEST_FAILURE_LOG_INTERVAL_MS) {
    previous.suppressedCount += 1
    return
  }
  if (previous?.suppressedCount > 0) {
    entry.suppressedCount = previous.suppressedCount
  }
  logger?.error?.(entry)
  state.set(key, {
    routeKey: createRequestRouteKey({
      method,
      route,
    }),
    errorCode: entry.errorCode,
    lastLoggedAt: timestamp,
    suppressedCount: 0,
  })
  if (state.size > MAX_RETAINED_REQUEST_FAILURES) {
    state.delete(state.keys().next().value)
  }
}

export function logRequestRecovery({ logger, method, route } = {}) {
  try {
    if (typeof logger?.info !== "function") {
      return
    }
    const state = getRequestFailureLogState(logger)
    const routeKey = createRequestRouteKey({
      method,
      route,
    })
    const recovered = []
    const recoveredKeys = []
    for (const [key, failure] of state) {
      if (failure.routeKey === routeKey) {
        recovered.push(failure)
        recoveredKeys.push(key)
      }
    }
    if (recovered.length === 0) {
      return
    }
    const previousErrorCodes = [...new Set(recovered.map((failure) => failure.errorCode))].slice(0, 8)
    let suppressedCount = 0
    for (const failure of recovered) {
      suppressedCount += failure.suppressedCount
    }
    logger.info({
      message: "Trading-history API request recovered",
      component: "trading-history-api",
      method,
      route,
      previousErrorCode: previousErrorCodes[0],
      previousErrorCodes,
      suppressedCount,
    })
    for (const key of recoveredKeys) {
      state.delete(key)
    }
  } catch {
    // API recovery diagnostics must not interrupt the response or server lifecycle.
  }
}

export function logRequestFailure({ logger, error, operation, route, method } = {}) {
  try {
    const entry = {
      message: "Trading-history API request failed",
      component: "trading-history-api",
      ...(operation === undefined ? {} : { operation }),
      ...(route === undefined ? {} : { route }),
      ...(method === undefined ? {} : { method }),
      ...findSafeDatabaseProviderContext(error),
      providerCauseChain: describeSafeDatabaseProviderCauseChain(error),
      errorName: error?.name ?? "Error",
      errorCode: error?.code ?? "HARVESTER_TRADING_HISTORY_API_REQUEST_FAILED",
    }
    reportRateLimitedRequestFailure({
      logger,
      entry,
      method,
      route,
      operation,
    })
  } catch {
    // API diagnostics must not interrupt the response or server lifecycle.
  }
}

