import { createServer } from "node:http"
import { attachTradingHistoryWebSocket } from "./trading-history-websocket.js"
import { isLocalDashboardOrigin } from "./is-local-dashboard-origin.js"
import { handleEarlyRequestRoutes, handleOptionalYoutubeManagerRequest } from "./trading-history-api-auxiliary-routes.js"
import {
  API_PREFIX,
  LIST_ROUTES,
  REQUIRED_QUERY_METHODS,
  TradingHistoryApiRequestError,
  sendJson,
  sendApiError,
  parseListQuery,
  decodeRecordId,
  sendQueryResult,
} from "./trading-history-api-http.js"
import { logRequestFailure, logRequestRecovery } from "./trading-history-api-failure-logging.js"
import {
  handleLedgerRequest,
} from "./trading-history-api-ledger-routes.js"
const METADATA_ROUTE = `${API_PREFIX}/metadata`
const DEFAULT_HOST = "127.0.0.1"
const IPV6_LOOPBACK_HOST = "::1"
const DEFAULT_PORT = 4201
const MAX_HEADER_SIZE = 8_192
const REQUEST_TIMEOUT_MS = 5_000
const HEADERS_TIMEOUT_MS = 6_000
const KEEP_ALIVE_TIMEOUT_MS = 5_000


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



async function handleYoutubeManagerRoute({
  request,
  response,
  youtubeManagerRequestHandler,
  youtubeManagerAvailability,
  getServer,
} = {}) {
  return handleOptionalYoutubeManagerRequest({
    request,
    response,
    youtubeManagerRequestHandler,
    youtubeManagerAvailability,
    getServer,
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
   tradingConsoles,
   ledger,
   youtubeManagerRequestHandler,
   youtubeManagerAvailability,
   getServer } = {}) {
  return async (...requestArguments) => {
    const [request, response] = requestArguments
    const requestRoute = attachRequestRecoveryLogging({
      request,
      response,
      logger,
    })
    response.tradingHistoryOrigin = isLocalDashboardOrigin(request.headers.origin) ? request.headers.origin : undefined
    response.scenarioRunnerOrigin = response.tradingHistoryOrigin
    try {
      if (await handleYoutubeManagerRoute({
        request,
        response,
        youtubeManagerRequestHandler,
        youtubeManagerAvailability,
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
   youtubeManagerRequestHandler,
   youtubeManagerAvailability } = {}) {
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
    youtubeManagerAvailability,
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
 * @returns {Promise<Readonly<{address: object, addresses: object[], close: Function}>>} Bound loopback servers and lifecycle handle.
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
   youtubeManagerRequestHandler,
   youtubeManagerAvailability }) {
  const serverOptions = {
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
    youtubeManagerAvailability,
  }
  const server = createConfiguredServer(serverOptions)
  const ipv6Server = createConfiguredServer(serverOptions)
  const websocket = eventBus
    ? attachTradingHistoryWebSocket({
        servers: [server, ipv6Server],
        eventBus,
        exchangeAccounts,
        subscribeExchangeAccountUpdates,
        operator,
      })
    : null
  return {
    server,
    ipv6Server,
    websocket,
  }
}

function logIpv6LoopbackBindFailure({ logger, error } = {}) {
  try {
    logger?.warn?.({
      message: "Harvester API could not bind its IPv6 loopback alias; localhost requests may fail when the browser resolves localhost to ::1.",
      component: "trading-history-api",
      operation: "bind-ipv6-loopback",
      errorName: error?.name ?? "Error",
      errorCode: "HARVESTER_API_IPV6_LOOPBACK_UNAVAILABLE",
      causeCode: error?.code ?? null,
      reason: typeof error?.message === "string" ? error.message : "IPv6 loopback binding failed.",
      error: {
        name: error?.name ?? "Error",
        code: error?.code ?? null,
        message: typeof error?.message === "string" ? error.message : "IPv6 loopback binding failed.",
      },
    })
  } catch {
    // The IPv6 alias is an additional local transport path; diagnostics must not interrupt trading startup.
  }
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
  youtubeManagerAvailability,
} = {}) {
  const configuration = validateApiServerConfiguration({
    queries,
    environment,
    host,
    port,
  })
  const { server,
    ipv6Server,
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
    youtubeManagerAvailability,
  })
  try {
    await listenServer({
      server,
      host: configuration.host,
      port: configuration.port,
    })
  } catch (error) {
    await websocket?.close()
    await Promise.all([
      closeServer(ipv6Server),
      closeServer(server),
    ])
    throw error
  }
  try {
    await listenServer({
      server: ipv6Server,
      host: IPV6_LOOPBACK_HOST,
      port: server.address().port,
    })
  } catch (error) {
    logIpv6LoopbackBindFailure({
      logger,
      error,
    })
  }
  return Object.freeze({
    address: server.address(),
    addresses: Object.freeze([
      server.address(),
      ...(ipv6Server.listening ? [ipv6Server.address()] : []),
    ]),
    close: async () => {
      await websocket?.close()
      await Promise.all([
        closeServer(ipv6Server),
        closeServer(server),
      ])
    },
  })
}


