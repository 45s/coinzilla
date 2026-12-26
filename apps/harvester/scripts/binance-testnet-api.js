import { createHmac } from "node:crypto"
import { isValidBinanceSpotSymbol } from "../src/domain/binance-market-symbol.js"
import { isValidBinanceHistoryLimit, MAX_BINANCE_HISTORY_LIMIT } from "./binance-testnet-history-constraints.js"

const TESTNET_BASE_URL = "https://testnet.binance.vision"
const RECV_WINDOW = 5000
const REQUEST_TIMEOUT_MS = 15000

export const createPublicQuery = ({ params = {} }) => ({
  query: new URLSearchParams(params).toString(),
})

export const createSignedQuery = ({ params = {}, timestamp, apiSecret }) => {
  if (!apiSecret) {
    throw new Error("Binance API secret is required to sign a TESTNET request")
  }

  const query = new URLSearchParams({
    ...params,
    recvWindow: String(RECV_WINDOW),
    timestamp: String(timestamp),
  })

  const signature = createHmac("sha256", apiSecret)
    .update(query.toString())
    .digest("hex")

  query.set("signature", signature)

  return { query: query.toString() }
}

const getCredentials = () => {
  const apiKey = process.env.BINANCE_API_KEY
  const apiSecret = process.env.BINANCE_API_SECRET_KEY

  if (!apiKey || !apiSecret) {
    throw new Error(
      "Missing BINANCE_API_KEY or BINANCE_API_SECRET_KEY. Set TESTNET credentials in apps/harvester/.env.development.",
    )
  }

  return { apiKey,
apiSecret }
}

const readResponse = async ({ response }) => {
  const responseText = await response.text()
  let data

  try {
    data = JSON.parse(responseText)
  } catch {
    throw new Error(
      `Binance TESTNET returned a non-JSON response (HTTP ${response.status})`,
    )
  }

  if (!response.ok) {
    throw new Error(
      `Binance TESTNET API error (HTTP ${response.status}, code ${data.code ?? "unknown"}): ${data.msg ?? "Request failed"}`,
    )
  }

  return { data }
}

export const binanceTestnetPublicRequest = async ({ method, path, params = {} }) => {
  const { query } = createPublicQuery({ params })
  const url = query
    ? `${TESTNET_BASE_URL}${path}?${query}`
    : `${TESTNET_BASE_URL}${path}`
  const response = await fetch(url, {
    method,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  })

  return readResponse({ response })
}

export const binanceTestnetRequest = async ({
  method,
  path,
  params = {},
}) => {
  const { apiKey, apiSecret } = getCredentials()
  const { query } = createSignedQuery({
    params,
    timestamp: Date.now(),
    apiSecret,
  })

  const response = await fetch(`${TESTNET_BASE_URL}${path}?${query}`, {
    method,
    headers: { "X-MBX-APIKEY": apiKey },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  })

  return readResponse({ response })
}

export const getOpenOrders = async () => {
  const { data } = await binanceTestnetRequest({
    method: "GET",
    path: "/api/v3/openOrders",
  })

  if (!Array.isArray(data)) {
    throw new Error("Binance TESTNET returned an invalid open-orders response")
  }

  return { orders: data }
}

export const cancelOpenOrdersForSymbol = async ({ symbol }) => {
  if (!symbol || typeof symbol !== "string") {
    throw new Error("A valid symbol is required to cancel open orders")
  }

  const { data } = await binanceTestnetRequest({
    method: "DELETE",
    path: "/api/v3/openOrders",
    params: { symbol },
  })

  return { result: data }
}

export const getAccountBalances = async () => {
  const { data } = await binanceTestnetRequest({
    method: "GET",
    path: "/api/v3/account",
  })

  if (!data || typeof data !== "object" || !Array.isArray(data.balances)) {
    throw new Error("Binance TESTNET returned an invalid account response")
  }

  return { balances: data.balances }
}

export const getMyTrades = async ({ symbol, limit = 1000, fromId }) => {
  if (!isValidBinanceSpotSymbol(symbol)) {
    throw new TypeError("A valid uppercase Binance symbol is required for trade history")
  }
  if (!isValidBinanceHistoryLimit(limit)) {
    throw new RangeError(`Trade history limit must be an integer between 1 and ${MAX_BINANCE_HISTORY_LIMIT}`)
  }
  if (fromId !== undefined && (!Number.isSafeInteger(fromId) || fromId < 0)) {
    throw new RangeError("Trade history fromId must be a non-negative safe integer")
  }

  const { data } = await binanceTestnetRequest({
    method: "GET",
    path: "/api/v3/myTrades",
    params: { symbol,
limit,
...(fromId === undefined ? {} : { fromId }) },
  })

  if (!Array.isArray(data)) {
    throw new Error("Binance TESTNET returned an invalid trade-history response")
  }

  return { trades: data }
}

export const getOrderHistory = async ({ symbol, limit = 20 }) => {
  if (!isValidBinanceSpotSymbol(symbol)) {
    throw new TypeError("A valid uppercase Binance symbol is required for order history")
  }
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000) {
    throw new RangeError(`Order history limit must be an integer between 1 and ${MAX_BINANCE_HISTORY_LIMIT}`)
  }

  const { data } = await binanceTestnetRequest({
    method: "GET",
    path: "/api/v3/allOrders",
    params: { symbol,
limit },
  })

  if (!Array.isArray(data)) {
    throw new Error("Binance TESTNET returned an invalid order-history response")
  }

  return { orders: data }
}
