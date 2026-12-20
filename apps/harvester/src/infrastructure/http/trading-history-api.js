import { createServer } from "node:http"
import { SystemCustomError } from "@coinzilla/utils"
import { attachTradingHistoryWebSocket } from "./trading-history-websocket.js"
import { handleOperatorControlRequest } from "./operator-control-api.js"
import { handleExchangeAccountRequest } from "./exchange-account-api.js"
import { handleTradingConsoleRequest } from "../../trading-console/infrastructure/trading-console-api.js"
import { handleScenarioRunnerRequest } from "./scenario-runner-api.js"
import { isLocalDashboardOrigin } from "./is-local-dashboard-origin.js"
import { isYoutubeManagerRequest } from "../../youtube-manager/infrastructure/http/create-youtube-manager-server.js"
import {
  describeSafeDatabaseProviderCauseChain,
  findSafeDatabaseProviderContext,
} from "../database/safe-database-provider-diagnostics.js"

const API_PREFIX = "/api/v1/trading"
const METADATA_ROUTE = `${API_PREFIX}/metadata`
const LEDGER_ROUTE = `${API_PREFIX}/ledger`
const LEDGER_SYNC_ROUTE = `${LEDGER_ROUTE}/sync`
const LEDGER_SYNC_STATUS_ROUTE = `${LEDGER_ROUTE}/sync-status`
const LEDGER_STORAGE_STATUS_ROUTE = `${LEDGER_ROUTE}/storage-status`
const BITUNIX_FUTURES_MARKETS_ROUTE = "/api/v1/markets/bitunix/futures"
const DEFAULT_HOST = "127.0.0.1"
const IPV6_LOOPBACK_HOST = "::1"
const IPV6_LOOPBACK_UNAVAILABLE_CODES = new Set(["EAFNOSUPPORT", "EADDRNOTAVAIL", "ENETUNREACH"])
const DEFAULT_PORT = 4201
const MAX_HEADER_SIZE = 8_192
const REQUEST_TIMEOUT_MS = 5_000
const HEADERS_TIMEOUT_MS = 6_000
const KEEP_ALIVE_TIMEOUT_MS = 5_000
const REQUEST_FAILURE_LOG_INTERVAL_MS = 60_000
const MAX_RETAINED_REQUEST_FAILURES = 1_000
const requestFailureLogStates = new WeakMap()
const defaultRequestFailureLogState = new Map()

const ORDER_FILTERS = new Set([
  "symbol",
  "side",
  "status",
  "providerType",
  "providerInstanceId",
  "accountId",
  "strategyId",
])

const FILL_FILTERS = new Set([
  "symbol",
  "side",
  "providerType",
  "providerInstanceId",
  "accountId",
  "strategyId",
  "commissionStatus",
])

const COMMISSION_FILTERS = new Set([
  "symbol",
  "side",
  "assetCode",
  "providerType",
  "providerInstanceId",
  "accountId",
  "strategyId",
])

const LIST_ROUTES = Object.freeze({
  [`${API_PREFIX}/orders`]: Object.freeze({
    method: "listOrders",
    allowedFilters: ORDER_FILTERS,
  }),
  [`${API_PREFIX}/fills`]: Object.freeze({
    method: "listFills",
    allowedFilters: FILL_FILTERS,
  }),
  [`${API_PREFIX}/commissions`]: Object.freeze({
    method: "listCommissions",
    allowedFilters: COMMISSION_FILTERS,
  }),
})

const REQUIRED_QUERY_METHODS = Object.freeze([
  "getSummary",
  "listOrders",
  "getOrder",
  "listFills",
  "getFill",
  "listCommissions",
])

class TradingHistoryApiRequestError extends SystemCustomError {
  constructor({ message,
     code,
     status,
     cause } = {}) {
    super(message, {
      code,
      ...(cause === undefined ? {} : { cause }),
    })
    this.status = status
  }
}

function createRequestError({ message,
   code,
   status = 400,
   cause } = {}) {
  return new TradingHistoryApiRequestError({
    message,
    code,
    status,
    ...(cause === undefined ? {} : { cause }),
  })
}

function createResponseHeaders({ origin } = {}) {
  const headers = {
    "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Max-Age": "600",
    "Cache-Control": "no-store",
    "Content-Type": "application/json; charset=utf-8",
    "X-Content-Type-Options": "nosniff",
  }
  if (isLocalDashboardOrigin(origin)) {
    headers["Access-Control-Allow-Origin"] = origin
    headers.Vary = "Origin"
  }
  return headers
}

function sendJson({ response,
   status,
   body } = {}) {
  if (response.destroyed || response.writableEnded) {
    return
  }
  response.writeHead(status, createResponseHeaders({ origin: response.tradingHistoryOrigin }))
  response.end(JSON.stringify(body))
}

function sendApiError({ response,
   status,
   code,
   message } = {}) {
  sendJson({
    response,
    status,
    body: {
      ok: false,
      error: {
        code,
        message,
      },
    },
  })
}

function parseIntegerParameter({ searchParams,
   name,
   fallback } = {}) {
  const values = searchParams.getAll(name)
  if (values.length === 0) {
    return fallback
  }
  if (values.length !== 1 || !/^(0|[1-9][0-9]*)$/.test(values[0])) {
    throw createRequestError({
      message: "Trading-history pagination parameters are invalid.",
      code: "HARVESTER_TRADING_HISTORY_QUERY_INVALID",
    })
  }
  const value = Number(values[0])
  if (!Number.isSafeInteger(value)) {
    throw createRequestError({
      message: "Trading-history pagination parameters are invalid.",
      code: "HARVESTER_TRADING_HISTORY_QUERY_INVALID",
    })
  }
  return value
}

function parseListQuery({ searchParams,
   allowedFilters } = {}) {
  const filters = {}
  for (const key of searchParams.keys()) {
    if (key === "limit" || key === "offset") {
      continue
    }
    if (!allowedFilters.has(key) || searchParams.getAll(key).length !== 1) {
      throw createRequestError({
        message: "Trading-history filter parameters are invalid.",
        code: "HARVESTER_TRADING_HISTORY_QUERY_INVALID",
      })
    }
    filters[key] = searchParams.get(key)
  }
  return {
    filters,
    pagination: {
      limit: parseIntegerParameter({
        searchParams,
        name: "limit",
        fallback: 50,
      }),
      offset: parseIntegerParameter({
        searchParams,
        name: "offset",
        fallback: 0,
      }),
    },
  }
}

function decodeRecordId({ encodedId } = {}) {
  try {
    const id = decodeURIComponent(encodedId)
    if (id.length === 0 || id.length > 512 || id.trim() !== id) {
      throw new TypeError("Record identifier is invalid")
    }
    return id
  } catch (cause) {
    throw createRequestError({
      message: "Trading-history record identifier is invalid.",
      code: "HARVESTER_TRADING_HISTORY_RECORD_ID_INVALID",
      cause,
    })
  }
}

function sendQueryResult({ response,
   result,
   notFound = false } = {}) {
  if (result?.ok !== true) {
    const error = result?.errors?.[0]
    const invalidQuery = error?.code === "HARVESTER_TRADING_HISTORY_QUERY_INVALID"
    const persistenceUnavailable = error?.code === "HARVESTER_TRADING_HISTORY_PERSISTENCE_UNAVAILABLE"
    let status = 500
    let message = "Trading-history query failed."
    if (invalidQuery) {
      status = 400
      message = "Trading-history query parameters are invalid."
    } else if (persistenceUnavailable) {
      status = 503
      message = "Persisted trading history is unavailable until relational history persistence is restored."
    }
    sendApiError({
      response,
      status,
      code: error?.code ?? "HARVESTER_TRADING_HISTORY_QUERY_FAILED",
      message,
    })
    return
  }
  if (notFound && result.data === null) {
    sendApiError({
      response,
      status: 404,
      code: "HARVESTER_TRADING_HISTORY_RECORD_NOT_FOUND",
      message: "The requested trading-history record does not exist.",
    })
    return
  }
  sendJson({
    response,
    status: 200,
    body: {
      ok: true,
      data: result.data,
    },
  })
}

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

function logRequestRecovery({ logger, method, route } = {}) {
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

function logRequestFailure({ logger, error, operation, route, method } = {}) {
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

function handleOptionsRequest({ request,
   response } = {}) {
  if (request.method !== "OPTIONS") {
    return false
  }
  response.writeHead(204, createResponseHeaders({ origin: response.tradingHistoryOrigin }))
  response.end()
  return true
}

function handleMetadataRequest({ response,
   queries,
   environment } = {}) {
  const result = queries.getSummary()
  if (result?.ok !== true) {
    sendQueryResult({
      response,
      result,
    })
    return
  }
  sendJson({
    response,
    status: 200,
    body: {
      ok: true,
      data: {
        environment,
        records: result.data,
      },
    },
  })
}


async function handleBitunixFuturesMarketsRequest({ response,
   marketData,
   logger } = {}) {
  if (typeof marketData?.getBitunixFuturesMarkets !== "function") {
    sendApiError({
      response,
      status: 503,
      code: "HARVESTER_MARKET_DATA_UNAVAILABLE",
      message: "Public market data is not configured.",
    })
    return
  }
  try {
    const data = await marketData.getBitunixFuturesMarkets()
    sendJson({
      response,
      status: 200,
      body: {
        ok: true,
        data,
      },
    })
  } catch (error) {
    logRequestFailure({
      logger,
      error,
    })
    sendApiError({
      response,
      status: 502,
      code: "HARVESTER_MARKET_DATA_UPSTREAM_UNAVAILABLE",
      message: "Public market data is temporarily unavailable.",
    })
  }
}


async function handleBitunixFuturesMarketsRoute({ url,
   response,
   marketData,
   logger } = {}) {
  if (url.pathname !== BITUNIX_FUTURES_MARKETS_ROUTE) {
    return false
  }
  await handleBitunixFuturesMarketsRequest({
    response,
    marketData,
    logger,
  })
  return true
}

function handleListRequest({ response,
   queries,
   url,
   route } = {}) {
  const input = parseListQuery({
    searchParams: url.searchParams,
    allowedFilters: route.allowedFilters,
  })
  sendQueryResult({
    response,
    result: queries[route.method](input),
  })
}

function resolveDetailRoute(route) {
  const orderMatch = route.match(/^\/api\/v1\/trading\/orders\/([^/]+)$/)
  if (orderMatch) {
    return {
      method: "getOrder",
      encodedId: orderMatch[1],
    }
  }
  const fillMatch = route.match(/^\/api\/v1\/trading\/fills\/([^/]+)$/)
  if (fillMatch) {
    return {
      method: "getFill",
      encodedId: fillMatch[1],
    }
  }
  return null
}

function handleDetailRequest({ response,
   queries,
   route } = {}) {
  sendQueryResult({
    response,
    result: queries[route.method]({
      id: decodeRecordId({
        encodedId: route.encodedId,
      }),
    }),
    notFound: true,
  })
}

function handleRequestPreconditions({ request,
   response,
   pathname } = {}) {
  if (handleOptionsRequest({
    request,
    response,
  })) {
    return true
  }
  if (request.method !== "GET"
    && !(request.method === "POST" && pathname === LEDGER_SYNC_ROUTE)) {
    sendApiError({
      response,
      status: 405,
      code: "HARVESTER_TRADING_HISTORY_METHOD_NOT_ALLOWED",
      message: "Only GET requests and the Ledger synchronization POST are supported.",
    })
    return true
  }
  return false
}


async function handleConsoleAndScenarioRoutes({
  request,
  response,
  url,
  tradingConsoles,
  scenarioRunner,
  scenarioRunnerCatalog,
  scenarioWorkspace,
  logger,
}) {
  if (await handleTradingConsoleRequest({
    request,
    response,
    pathname: url.pathname,
    tradingConsoles,
  })) {
    return true
  }
  return handleScenarioRunnerRequest({
    request,
    response,
    pathname: url.pathname,
    runner: scenarioRunner,
    catalog: scenarioRunnerCatalog,
    workspace: scenarioWorkspace,
    logger,
  })
}

async function handleEarlyRequestRoutes({
  request,
  response,
  url,
  operator,
  marketData,
  logger,
  exchangeAccounts,
  scenarioRunner,
  scenarioRunnerCatalog,
  scenarioWorkspace,
  tradingConsoles,
} = {}) {
  if (await handleConsoleAndScenarioRoutes({
    request,
    response,
    url,
    tradingConsoles,
    scenarioRunner,
    scenarioRunnerCatalog,
    scenarioWorkspace,
    logger,
  })) {
    return true
  }
  if (await handleOperatorControlRequest({
    request,
    response,
    pathname: url.pathname,
    operator,
  })) {
    return true
  }
  if (handleRequestPreconditions({
    request,
    response,
    pathname: url.pathname,
  })) {
    return true
  }
  if (await handleExchangeAccountRequest({
    request,
    response,
    pathname: url.pathname,
    exchangeAccounts,
  })) {
    return true
  }
  return handleBitunixFuturesMarketsRoute({
    url,
    response,
    marketData,
    logger,
  })
}

function resolveLedgerRoute({ request,
   url } = {}) {
  if (url.pathname === LEDGER_ROUTE && request.method === "GET") {
    return "snapshot"
  }
  if (url.pathname === LEDGER_SYNC_ROUTE && request.method === "POST") {
    return "synchronize"
  }
  if (url.pathname === LEDGER_SYNC_STATUS_ROUTE && request.method === "GET") {
    return "status"
  }
  if (url.pathname === LEDGER_STORAGE_STATUS_ROUTE && request.method === "GET") {
    return "storage-status"
  }
  return null
}

async function executeLedgerStorageStatus({ ledger } = {}) {
  if (typeof ledger?.getStorageStatus === "function") {
    return ledger.getStorageStatus()
  }
  const configured = ledger?.available === false
    && ledger.code !== "LEDGER_MONGODB_NOT_CONFIGURED"
  return {
    state: configured ? "unavailable" : "not_configured",
    configured,
    databaseName: null,
    checkedAt: new Date().toISOString(),
    latencyMs: null,
    collections: null,
    errorCode: ledger?.code ?? "LEDGER_MONGODB_NOT_CONFIGURED",
  }
}

async function executeLedgerRoute({ route,
   ledger } = {}) {
  if (route === "snapshot") {
    return ledger.getSnapshot()
  }
  if (route === "synchronize") {
    return ledger.startSynchronization()
  }
  if (route === "storage-status") {
    return executeLedgerStorageStatus({ ledger })
  }
  return ledger.getSynchronizationStatuses()
}

async function handleLedgerRequest({ request,
   response,
   url,
   ledger,
   logger } = {}) {
  const route = resolveLedgerRoute({
    request,
    url,
  })
  if (route === null) {
    return false
  }
  if (route !== "storage-status" && ledger?.available !== true) {
    sendApiError({
      response,
      status: 503,
      code: ledger?.code ?? "LEDGER_MONGODB_NOT_CONFIGURED",
      message: "Ledger execution history is unavailable because MongoDB persistence is not ready.",
    })
    return true
  }
  try {
    const data = await executeLedgerRoute({
      route,
      ledger,
    })
    sendJson({
      response,
      status: route === "synchronize" ? 202 : 200,
      body: {
        ok: true,
        data,
      },
    })
  } catch (error) {
    logRequestFailure({
      logger,
      error,
      operation: route,
      route: url.pathname,
      method: request.method,
    })
    sendApiError({
      response,
      status: 500,
      code: error?.code ?? "HARVESTER_LEDGER_REQUEST_FAILED",
      message: "Ledger request failed.",
    })
  }
  return true
}

function handleTradingHistoryReadRoute({ response,
   queries,
   environment,
   url } = {}) {
  if (url.pathname === METADATA_ROUTE) {
    handleMetadataRequest({
      response,
      queries,
      environment,
    })
    return
  }
  const listRoute = LIST_ROUTES[url.pathname]
  if (listRoute) {
    handleListRequest({
      response,
      queries,
      url,
      route: listRoute,
    })
    return
  }
  const detailRoute = resolveDetailRoute(url.pathname)
  if (detailRoute) {
    handleDetailRequest({
      response,
      queries,
      route: detailRoute,
    })
    return
  }
  sendApiError({
    response,
    status: 404,
    code: "HARVESTER_TRADING_HISTORY_ROUTE_NOT_FOUND",
    message: "The requested trading-history API resource does not exist.",
  })
}

async function handleTradingHistoryRequest({
  request,
  response,
  queries,
  environment,
  operator,
  marketData,
  logger,
  exchangeAccounts,
  scenarioRunner,
  scenarioRunnerCatalog,
  scenarioWorkspace,
  tradingConsoles,
  ledger,
} = {}) {
  const url = new URL(request.url ?? "/", "http://127.0.0.1")
  const earlyRouteHandled = await handleEarlyRequestRoutes({
    request,
    response,
    url,
    operator,
    marketData,
    logger,
    exchangeAccounts,
    scenarioRunner,
    scenarioRunnerCatalog,
    scenarioWorkspace,
    tradingConsoles,
  })
  if (earlyRouteHandled) {
    return
  }
  const ledgerRouteHandled = await handleLedgerRequest({
    request,
    response,
    url,
    ledger,
    logger,
  })
  if (ledgerRouteHandled) {
    return
  }
  handleTradingHistoryReadRoute({
    response,
    queries,
    environment,
    url,
  })
}

function attachRequestRecoveryLogging({ request, response, logger } = {}) {
  let route
  try {
    route = typeof request.url === "string"
      ? new URL(request.url, "http://127.0.0.1").pathname
      : undefined
  } catch {
    route = undefined
  }
  response.once?.("finish", () => {
    if (response.statusCode >= 200 && response.statusCode < 300) {
      logRequestRecovery({
        logger,
        method: request.method,
        route,
      })
    }
  })
  return route
}

function handleRequestFailure({ error, logger, request, response, route } = {}) {
  if (error instanceof TradingHistoryApiRequestError) {
    sendApiError({
      response,
      status: error.status,
      code: error.code,
      message: error.status === 400
        ? error.message
        : "Trading-history API request failed.",
    })
    return
  }
  logRequestFailure({
    logger,
    error,
    method: request.method,
    route,
  })
  sendApiError({
    response,
    status: 500,
    code: "HARVESTER_TRADING_HISTORY_API_REQUEST_FAILED",
    message: "Trading-history API request failed.",
  })
}

async function handleOptionalYoutubeManagerRequest({
  request,
  response,
  youtubeManagerRequestHandler,
  getServer,
} = {}) {
  if (!isYoutubeManagerRequest(request)) {
    return false
  }
  if (typeof youtubeManagerRequestHandler !== "function") {
    sendApiError({
      response,
      status: 503,
      code: "HARVESTER_YOUTUBE_MANAGER_UNAVAILABLE",
      message: "The optional YouTube integration is unavailable.",
    })
    return true
  }
  await youtubeManagerRequestHandler({
    request,
    response,
    server: getServer(),
  })
  return true
}

function createRequestHandler({ queries,
   environment,
   logger,
   operator,
   marketData,
   exchangeAccounts,
   scenarioRunner,
   scenarioRunnerCatalog,
   scenarioWorkspace,
   tradingConsoles,
   ledger,
   youtubeManagerRequestHandler,
   getServer } = {}) {
  return async (...requestArguments) => {
    const [request, response] = requestArguments
    const requestRoute = attachRequestRecoveryLogging({
      request,
      response,
      logger,
    })
    response.tradingHistoryOrigin = isLocalDashboardOrigin(request.headers.origin)
      ? request.headers.origin
      : undefined
    response.scenarioRunnerOrigin = response.tradingHistoryOrigin
    try {
      if (await handleOptionalYoutubeManagerRequest({
        request,
        response,
        youtubeManagerRequestHandler,
        getServer,
      })) {
        return
      }
      await handleTradingHistoryRequest({
        request,
        response,
        queries,
        environment,
        operator,
        marketData,
        logger,
        exchangeAccounts,
        scenarioRunner,
        scenarioRunnerCatalog,
        scenarioWorkspace,
        tradingConsoles,
        ledger,
      })
    } catch (error) {
      handleRequestFailure({
        error,
        logger,
        request,
        response,
        route: requestRoute,
      })
    }
  }
}

async function closeServer(server) {
  if (!server.listening) {
    return
  }
  await new Promise((...callbacks) => {
    const [resolve, reject] = callbacks
    server.close((error) => {
      if (error) {
        reject(error)
        return
      }
      resolve()
    })
  })
}

async function closeApiListeners(listeners) {
  const errors = []
  for (const listener of listeners) {
    try {
      await listener.websocket?.close()
    } catch (error) {
      errors.push(error)
    }
  }
  for (const listener of listeners) {
    try {
      await closeServer(listener.server)
    } catch (error) {
      errors.push(error)
    }
  }
  if (errors.length > 0) {
    throw new AggregateError(errors, "Harvester loopback API listener shutdown failed")
  }
}

function logIpv6LoopbackUnavailable(logger, error) {
  try {
    logger?.warn?.({
      message: "Harvester API could not bind the optional IPv6 localhost loopback alias; IPv4 loopback remains available.",
      component: "trading-history-api",
      errorCode: "HARVESTER_TRADING_HISTORY_API_IPV6_LOOPBACK_UNAVAILABLE",
      causeCode: error?.code ?? "UNKNOWN",
    })
  } catch {
    // Optional listener diagnostics must not interrupt API startup.
  }
}

function validateApiEnvironment(environment) {
  if (environment !== "testnet" && environment !== "live") {
    throw new TypeError("Trading-history API environment must be exactly testnet or live.")
  }
}

function validateApiHost(host) {
  if (host !== DEFAULT_HOST) {
    throw new TypeError("The unauthenticated trading-history API must bind to 127.0.0.1.")
  }
}

function validateApiPort(port) {
  if (!Number.isSafeInteger(port) || port < 0 || port > 65_535) {
    throw new TypeError("HARVESTER_API_PORT must be an integer between 0 and 65535.")
  }
}

function validateQueryOperations(queries) {
  for (const method of REQUIRED_QUERY_METHODS) {
    if (typeof queries?.[method] !== "function") {
      throw new TypeError(`Trading-history API requires the application query ${method}()`)
    }
  }
}

function validateApiServerConfiguration({
  queries,
  environment,
  host = DEFAULT_HOST,
  port = DEFAULT_PORT,
} = {}) {
  validateApiEnvironment(environment)
  validateApiHost(host)
  validateApiPort(port)
  validateQueryOperations(queries)
  return Object.freeze({
    queries,
    environment,
    host,
    port,
  })
}

function createConfiguredServer({ queries,
   environment,
   logger,
   operator,
   marketData,
   exchangeAccounts,
   scenarioRunner,
   scenarioRunnerCatalog,
   scenarioWorkspace,
   tradingConsoles,
   ledger,
   youtubeManagerRequestHandler } = {}) {
  const serverReference = { server: null }
  const server = createServer({
    maxHeaderSize: MAX_HEADER_SIZE,
  }, createRequestHandler({
    queries,
    environment,
    logger,
    operator,
    marketData,
    exchangeAccounts,
    scenarioRunner,
    scenarioRunnerCatalog,
    scenarioWorkspace,
    tradingConsoles,
    ledger,
    youtubeManagerRequestHandler,
    getServer: () => serverReference.server,
  }))
  serverReference.server = server
  server.requestTimeout = REQUEST_TIMEOUT_MS
  server.headersTimeout = HEADERS_TIMEOUT_MS
  server.keepAliveTimeout = KEEP_ALIVE_TIMEOUT_MS
  server.maxRequestsPerSocket = 100
  return server
}

async function listenServer({ server,
   host,
   port } = {}) {
  await new Promise((...callbacks) => {
    const [resolve, reject] = callbacks
    server.once("error", reject)
    server.once("listening", () => {
      server.off("error", reject)
      resolve()
    })
    server.listen(port, host)
  })
}

/**
 * Start the versioned local HTTP and WebSocket adapters for trading history.
 *
 * @param {{queries: object, environment: "testnet"|"live", host?: string, port?: number, logger?: object, eventBus?: object, operator?: object, marketData?: object}} input
 * @returns {Promise<Readonly<{address: object, close: Function}>>} Bound server and lifecycle handle.
 */
function createTradingHistoryApiServer({ configuration,
   logger,
   eventBus,
   operator,
   marketData,
  exchangeAccounts,
   subscribeExchangeAccountUpdates,
   scenarioRunner,
   scenarioRunnerCatalog,
  scenarioWorkspace,
  tradingConsoles,
   ledger,
   youtubeManagerRequestHandler }) {
  const server = createConfiguredServer({
    queries: configuration.queries,
    environment: configuration.environment,
    logger,
    operator,
    marketData,
    exchangeAccounts,
    scenarioRunner,
    scenarioRunnerCatalog,
    scenarioWorkspace,
    tradingConsoles,
    ledger,
    youtubeManagerRequestHandler,
  })
  const websocket = eventBus
    ? attachTradingHistoryWebSocket({
        server,
        eventBus,
        exchangeAccounts,
        subscribeExchangeAccountUpdates,
        operator,
      })
    : null
  return { server,
     websocket }
}

export async function startTradingHistoryApiServer({
  queries,
  environment,
  host = DEFAULT_HOST,
  port = DEFAULT_PORT,
  logger,
  eventBus,
  operator,
  marketData,
  exchangeAccounts = [],
  subscribeExchangeAccountUpdates,
  scenarioRunner,
  scenarioRunnerCatalog,
  scenarioWorkspace,
  tradingConsoles,
  ledger,
  youtubeManagerRequestHandler,
} = {}) {
  const configuration = validateApiServerConfiguration({
    queries,
    environment,
    host,
    port,
  })
  const listenerOptions = {
    configuration,
    logger,
    eventBus,
    operator,
    marketData,
    exchangeAccounts,
    subscribeExchangeAccountUpdates,
    scenarioRunner,
    scenarioRunnerCatalog,
    scenarioWorkspace,
    tradingConsoles,
    ledger,
    youtubeManagerRequestHandler,
  }
  const ipv4Listener = createTradingHistoryApiServer(listenerOptions)
  const ipv6Listener = createTradingHistoryApiServer(listenerOptions)
  const listeners = [ipv4Listener, ipv6Listener]
  try {
    await listenServer({
      server: ipv4Listener.server,
      host: configuration.host,
      port: configuration.port,
    })
    const boundPort = ipv4Listener.server.address().port
    try {
      await listenServer({
        server: ipv6Listener.server,
        host: IPV6_LOOPBACK_HOST,
        port: boundPort,
      })
    } catch (error) {
      if (!IPV6_LOOPBACK_UNAVAILABLE_CODES.has(error?.code)) {
        throw error
      }
      listeners.pop()
      await closeApiListeners([ipv6Listener])
      logIpv6LoopbackUnavailable(logger, error)
    }
  } catch (error) {
    try {
      await closeApiListeners(listeners)
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        "Harvester API startup and listener cleanup both failed",
        { cause: error },
      )
    }
    throw error
  }
  return Object.freeze({
    address: ipv4Listener.server.address(),
    close: () => closeApiListeners(listeners),
  })
}
