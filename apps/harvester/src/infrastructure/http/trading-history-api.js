import { isLocalDashboardOrigin } from "./is-local-dashboard-origin.js"
import { handleEarlyRequestRoutes, handleOptionalYoutubeManagerRequest } from "./trading-history-api-auxiliary-routes.js"
import {
  API_PREFIX,
  LIST_ROUTES,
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
import { createTradingHistoryApiServerStarter } from "./trading-history-api-server.js"
const METADATA_ROUTE = `${API_PREFIX}/metadata`
const DEFAULT_HOST = "127.0.0.1"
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

const startApiServer = createTradingHistoryApiServerStarter({ createRequestHandler })

export function startTradingHistoryApiServer(options = {}) {
  return startApiServer(options)
}
