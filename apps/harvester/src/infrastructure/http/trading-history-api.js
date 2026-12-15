import { createServer } from "node:http"
import { SystemCustomError } from "@coinzilla/utils"
import { attachTradingHistoryWebSocket } from "./trading-history-websocket.js"
import { handleOperatorControlRequest } from "./operator-control-api.js"
import { handleExchangeAccountRequest } from "./exchange-account-api.js"
import { handleScenarioRunnerRequest } from "./scenario-runner-api.js"
import { isLocalDashboardOrigin } from "./is-local-dashboard-origin.js"

const API_PREFIX = "/api/v1/trading"
const METADATA_ROUTE = `${API_PREFIX}/metadata`
const LEDGER_ROUTE = `${API_PREFIX}/ledger`
const LEDGER_SYNC_ROUTE = `${LEDGER_ROUTE}/sync`
const LEDGER_SYNC_STATUS_ROUTE = `${LEDGER_ROUTE}/sync-status`
const LEDGER_STORAGE_STATUS_ROUTE = `${LEDGER_ROUTE}/storage-status`
const BITUNIX_FUTURES_MARKETS_ROUTE = "/api/v1/markets/bitunix/futures"
const DEFAULT_HOST = "127.0.0.1"
const DEFAULT_PORT = 4201
const MAX_HEADER_SIZE = 8_192
const REQUEST_TIMEOUT_MS = 5_000
const HEADERS_TIMEOUT_MS = 6_000
const KEEP_ALIVE_TIMEOUT_MS = 5_000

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

function findSafeDatabaseProviderContext(error) {
  const pending = [error]
  const visited = new Set()
  while (pending.length > 0) {
    const current = pending.shift()
    if (!current || visited.has(current)) {
      continue
    }
    visited.add(current)
    const { operation, collection } = current.context ?? {}
    if (
      typeof operation === "string" &&
      /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(operation) &&
      typeof collection === "string" &&
      /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(collection)
    ) {
      return {
        providerOperation: operation,
        providerCollection: collection,
      }
    }
    if (current.cause) {
      pending.push(current.cause)
    }
    if (Array.isArray(current.errors)) {
      pending.push(...current.errors)
    }
  }
  return {}
}

function describeSafeProviderCauseChain(error) {
  const pending = [error]
  const visited = new Set()
  const chain = []
  while (pending.length > 0 && chain.length < 8) {
    const current = pending.shift()
    if (!current || visited.has(current)) {
      continue
    }
    visited.add(current)
    const name = typeof current.name === "string" &&
      /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(current.name)
      ? current.name
      : "Error"
    const entry = { name }
    if (
      (typeof current.code === "string" &&
        /^[A-Za-z0-9_.-]{1,64}$/.test(current.code)) ||
      (typeof current.code === "number" && Number.isSafeInteger(current.code))
    ) {
      entry.code = current.code
    }
    if (
      typeof current.codeName === "string" &&
      /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(current.codeName)
    ) {
      entry.codeName = current.codeName
    }
    chain.push(entry)
    if (current.cause) {
      pending.push(current.cause)
    }
    if (Array.isArray(current.errors)) {
      pending.push(...current.errors)
    }
  }
  return chain
}

function logRequestFailure({ logger, error, operation, route, method } = {}) {
  try {
    logger?.error?.({
      message: "Trading-history API request failed",
      component: "trading-history-api",
      ...(operation === undefined ? {} : { operation }),
      ...(route === undefined ? {} : { route }),
      ...(method === undefined ? {} : { method }),
      ...findSafeDatabaseProviderContext(error),
      providerCauseChain: describeSafeProviderCauseChain(error),
      errorName: error?.name ?? "Error",
      errorCode: error?.code ?? "HARVESTER_TRADING_HISTORY_API_REQUEST_FAILED",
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
} = {}) {
  if (await handleScenarioRunnerRequest({
    request,
    response,
    pathname: url.pathname,
    runner: scenarioRunner,
    catalog: scenarioRunnerCatalog,
    workspace: scenarioWorkspace,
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

function createRequestHandler({ queries,
   environment,
   logger,
   operator,
   marketData,
   exchangeAccounts,
   scenarioRunner,
   scenarioRunnerCatalog,
   scenarioWorkspace,
   ledger } = {}) {
  return async (...requestArguments) => {
    const [request, response] = requestArguments
    response.tradingHistoryOrigin = isLocalDashboardOrigin(request.headers.origin)
      ? request.headers.origin
      : undefined
    response.scenarioRunnerOrigin = response.tradingHistoryOrigin
    try {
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
        ledger,
      })
    } catch (error) {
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
      })
      sendApiError({
        response,
        status: 500,
        code: "HARVESTER_TRADING_HISTORY_API_REQUEST_FAILED",
        message: "Trading-history API request failed.",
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
   ledger } = {}) {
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
    ledger,
  }))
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
   ledger }) {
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
    ledger,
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
  ledger,
} = {}) {
  const configuration = validateApiServerConfiguration({
    queries,
    environment,
    host,
    port,
  })
  const { server,
     websocket } = createTradingHistoryApiServer({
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
    ledger,
  })
  try {
    await listenServer({
      server,
      host: configuration.host,
      port: configuration.port,
    })
  } catch (error) {
    await websocket?.close()
    throw error
  }
  return Object.freeze({
    address: server.address(),
    close: async () => {
      await websocket?.close()
      await closeServer(server)
    },
  })
}
