import { SystemCustomError } from "@coinzilla/utils"
import { isLocalDashboardOrigin } from "./is-local-dashboard-origin.js"

const API_PREFIX = "/api/v1/trading"
const METADATA_ROUTE = `${API_PREFIX}/metadata`
const LEDGER_ROUTE = `${API_PREFIX}/ledger`
const LEDGER_SYNC_ROUTE = `${LEDGER_ROUTE}/sync`
const LEDGER_REBUILD_ROUTE = `${LEDGER_ROUTE}/rebuild`
const LEDGER_SYNC_STATUS_ROUTE = `${LEDGER_ROUTE}/sync-status`
const LEDGER_STORAGE_STATUS_ROUTE = `${LEDGER_ROUTE}/storage-status`
const BITUNIX_FUTURES_MARKETS_ROUTE = "/api/v1/markets/bitunix/futures"
const DEFAULT_HOST = "127.0.0.1"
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

