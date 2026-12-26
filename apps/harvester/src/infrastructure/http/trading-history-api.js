import { createServer } from "node:http"
import { attachTradingHistoryWebSocket } from "./trading-history-websocket.js"
import { handleOperatorControlRequest } from "./operator-control-api.js"
import { handleExchangeAccountRequest } from "./exchange-account-api.js"
import { handleTradingConsoleRequest } from "../../trading-console/infrastructure/trading-console-api.js"
import { handleScenarioRunnerRequest } from "./scenario-runner-api.js"
import { isYoutubeManagerRequest } from "../../youtube-manager/infrastructure/http/create-youtube-manager-server.js"
import {
} from "../database/safe-database-provider-diagnostics.js"

import {
  API_PREFIX,
  LIST_ROUTES,
  REQUIRED_QUERY_METHODS,
  TradingHistoryApiRequestError,
  createRequestError,
  createResponseHeaders,
  sendJson,
  sendApiError,
  parseListQuery,
  decodeRecordId,
  sendQueryResult,
} from "./trading-history-api-http.js"
import { logRequestFailure, logRequestRecovery } from "./trading-history-api-failure-logging.js"
import { LEDGER_ROUTE, handleLedgerRequest } from "./trading-history-api-ledger-routes.js"

const METADATA_ROUTE = `${API_PREFIX}/metadata`
const BITUNIX_FUTURES_MARKETS_ROUTE = "/api/v1/markets/bitunix/futures"
const DEFAULT_HOST = "127.0.0.1"
const DEFAULT_PORT = 4201
const MAX_HEADER_SIZE = 8_192
const REQUEST_TIMEOUT_MS = 5_000
const HEADERS_TIMEOUT_MS = 6_000
const KEEP_ALIVE_TIMEOUT_MS = 5_000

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
    && !(request.method === "POST" && [LEDGER_SYNC_ROUTE, LEDGER_REBUILD_ROUTE].includes(pathname))) {
    sendApiError({
      response,
      status: 405,
      code: "HARVESTER_TRADING_HISTORY_METHOD_NOT_ALLOWED",
      message: "Only GET requests and the Ledger synchronization/rebuild POST operations are supported.",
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
    tradingConsoles,
    ledger,
    youtubeManagerRequestHandler,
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

