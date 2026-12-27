import { createServer } from "node:http"
import { attachTradingHistoryWebSocket } from "./trading-history-websocket.js"
import { REQUIRED_QUERY_METHODS } from "./trading-history-api-http.js"

const DEFAULT_HOST = "127.0.0.1"
const IPV6_LOOPBACK_HOST = "::1"
const DEFAULT_PORT = 4201
const MAX_HEADER_SIZE = 8_192
const REQUEST_TIMEOUT_MS = 5_000
const HEADERS_TIMEOUT_MS = 6_000
const KEEP_ALIVE_TIMEOUT_MS = 5_000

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

function createConfiguredServer({
  createRequestHandler,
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
} = {}) {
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

async function listenServer({
































  server,
































  host,
































  port,
} = {}) {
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
function createTradingHistoryApiServer({
  createRequestHandler,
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
}) {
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
  const server = createConfiguredServer({




































    ...serverOptions,




































    createRequestHandler,
  })
  const ipv6Server = createConfiguredServer({




































    ...serverOptions,




































    createRequestHandler,
  })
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

function createIpv6LoopbackBindDiagnostic(error) {
  const message = typeof error?.message === "string"
    ? error.message
    : "IPv6 loopback binding failed."
  const name = error?.name ?? "Error"
  return {
    message: "Harvester API could not bind its IPv6 loopback alias; localhost requests may fail when the browser resolves localhost to ::1.",
    component: "trading-history-api",
    operation: "bind-ipv6-loopback",
    errorName: name,
    errorCode: "HARVESTER_API_IPV6_LOOPBACK_UNAVAILABLE",
    causeCode: error?.code ?? null,
    reason: message,
    error: {




















      name,




















      code: error?.code ?? null,




















      message,
    },
  }
}

function logIpv6LoopbackBindFailure({




















































  logger,




















































  error,
} = {}) {
  try {
    logger?.warn?.(createIpv6LoopbackBindDiagnostic(error))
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
  createRequestHandler,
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
      createRequestHandler,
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
  await startPrimaryServer({















    server,















    ipv6Server,















    websocket,















    configuration,
  })
  await startIpv6Server({



























    server,



























    ipv6Server,



























    logger,
  })
  return createServerHandle({


























    server,


























    ipv6Server,


























    websocket,
  })
}

async function startPrimaryServer({

















  server,

















  ipv6Server,

















  websocket,

















  configuration,
}) {
  try {
    await listenServer({














      server,














      host: configuration.host,














      port: configuration.port,
    })
  } catch (error) {
    await websocket?.close()
    await Promise.all([closeServer(ipv6Server), closeServer(server)])
    throw error
  }
}

async function startIpv6Server({






























  server,






























  ipv6Server,






























  logger,
}) {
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
}

function createServerHandle({




























  server,




























  ipv6Server,




























  websocket,
}) {
  return Object.freeze({
    address: server.address(),
    addresses: Object.freeze([
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                server.address(),
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                ...(ipv6Server.listening ? [ipv6Server.address()] : []),
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                ]),
    close: async () => {
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                await websocket?.close()
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                await Promise.all([closeServer(ipv6Server), closeServer(server)])
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                },
  })
}


export function createTradingHistoryApiServerStarter({ createRequestHandler } = {}) {
  return (options = {}) => startTradingHistoryApiServer({







































    ...options,







































    createRequestHandler,
  })
}
