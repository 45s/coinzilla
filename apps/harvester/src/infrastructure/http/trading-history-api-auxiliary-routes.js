import { sendApiError, sendJson, createResponseHeaders } from "./trading-history-api-http.js"
import { logRequestFailure } from "./trading-history-api-failure-logging.js"
import { LEDGER_SYNC_ROUTE, LEDGER_REBUILD_ROUTE } from "./trading-history-api-ledger-routes.js"
import { handleOperatorControlRequest } from "./operator-control-api.js"
import { handleExchangeAccountRequest } from "./exchange-account-api.js"
import { handleTradingConsoleRequest } from "../../trading-console/infrastructure/trading-console-api.js"
import { handleScenarioRunnerRequest } from "./scenario-runner-api.js"
import { isYoutubeManagerRequest } from "../../youtube-manager/infrastructure/http/create-youtube-manager-server.js"

const BITUNIX_FUTURES_MARKETS_ROUTE = "/api/v1/markets/bitunix/futures"

function handleOptionsRequest({ request,
   response } = {}) {
  if (request.method !== "OPTIONS") {
    return false
  }
  response.writeHead(204, createResponseHeaders({ origin: response.tradingHistoryOrigin }))
  response.end()
  return true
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

export async function handleEarlyRequestRoutes({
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

export async function handleOptionalYoutubeManagerRequest({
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
