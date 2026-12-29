import { BitunixFuturesBroker, BitunixFuturesConfig } from "@coinzilla/brokers"
import { createFuturesTradingConsole } from "../use-cases/create-futures-trading-console.js"

function safeMessage(value) {
  return String(value ?? "Bitunix Futures trading console initialization failed").replace(
    /(api[_-]?key|api[_-]?secret|signature|secret)\s*[:=]\s*[^\s,;]+/gi,
    "$1=[REDACTED]",
  )
}

function createUnavailable(reason) {
  const error = {
    code: "BITUNIX_FUTURES_CONSOLE_UNAVAILABLE",
    message: reason,
  }
  return Object.freeze({
    available: false,
    getStatus: () => ({
      available: false,
      userDataReady: false,
      orderMutationState: "UNAVAILABLE",
      reason,
    }),
    getWorkspace: async () => ({
      ok: false,
      error,
    }),
    reconcile: async () => ({
      ok: false,
      error,
    }),
    placeOrder: async () => ({
      ok: false,
      mutationOutcome: "NOT_SENT",
      orderOutcome: "NOT_SENT",
      error,
    }),
    close: async () => undefined,
  })
}

function resolveConfiguration({ env }) {
  if (env.BITUNIX_FUTURES_TRADING_CONSOLE_ENABLED !== "true") {
    return {
      reason: "Set BITUNIX_FUTURES_TRADING_CONSOLE_ENABLED=true to start the dedicated LIVE Bitunix Futures console.",
    }
  }
  const apiKey = env.BITUNIX_FUTURES_API_KEY
  const apiSecret = env.BITUNIX_FUTURES_API_SECRET
  if (!apiKey || !apiSecret) {
    return {
      reason: "Configure BITUNIX_FUTURES_API_KEY and BITUNIX_FUTURES_API_SECRET in the Harvester environment.",
    }
  }
  const allowLiveOrderMutations =
    env.BITUNIX_FUTURES_ALLOW_LIVE_ORDER_MUTATIONS === "true"
  const config = new BitunixFuturesConfig({
    apiKey,
    apiSecret,
    tradingMode: "live",
    allowLiveOrderMutations,
    allowLiveAccountMutations: false,
    allowLivePositionMutations: false,
    ...(env.BITUNIX_FUTURES_RATE_LIMIT_SCOPE
      ? { rateLimitScope: env.BITUNIX_FUTURES_RATE_LIMIT_SCOPE }
      : {}),
  })
  return {
    config,
    allowLiveOrderMutations,
  }
}


const PAGE_SIZE = 100
const MAX_PAGES = 100

async function readAllPages({ readPage, readItems, expectedTotal }) {
  const items = []
  let skip = 0
  let total
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const result = await readPage({ limit: PAGE_SIZE, skip })
    if (result?.ok !== true) return result
    const pageItems = readItems(result)
    if (!Array.isArray(pageItems) || pageItems.length > PAGE_SIZE) {
      return { ok: false, errors: [{ code: "BITUNIX_FUTURES_INVALID_PAGE", message: "The exchange returned an invalid reconciliation page." }] }
    }
    if (expectedTotal) {
      if (!Number.isSafeInteger(result.data?.total) || result.data.total < 0) {
        return { ok: false, errors: [{ code: "BITUNIX_FUTURES_INVALID_TOTAL", message: "The exchange returned an invalid reconciliation total." }] }
      }
      if (total === undefined) total = result.data.total
      if (total !== result.data.total) {
        return { ok: false, errors: [{ code: "BITUNIX_FUTURES_TOTAL_CHANGED", message: "The pending-order total changed during reconciliation." }] }
      }
    }
    items.push(...pageItems)
    if (expectedTotal) {
      if (items.length > total) return { ok: false, errors: [{ code: "BITUNIX_FUTURES_PAGE_OVERFLOW", message: "Reconciliation pages exceeded the reported total." }] }
      if (items.length === total) return { ok: true, data: items }
      if (pageItems.length === 0) return { ok: false, errors: [{ code: "BITUNIX_FUTURES_INCOMPLETE_PAGES", message: "Reconciliation ended before all reported items were read." }] }
    } else if (pageItems.length < PAGE_SIZE) {
      return { ok: true, data: items }
    }
    skip += pageItems.length
  }
  return { ok: false, errors: [{ code: "BITUNIX_FUTURES_PAGE_LIMIT", message: "Reconciliation exceeded its bounded page limit." }] }
}

function createBitunixFuturesPort({ broker }) {
  return {
    connect: () => broker.connect(),
    disconnect: () => broker.disconnect(),
    get isPrivateSessionReady() { return broker.isUserDataReady === true },
    listTradableMarkets: () => broker.getExchangeMarkets(),
    readBalances: ({ assetCode }) => broker.getBalances({ marginCoin: assetCode }),
    readPositions: () => broker.getFuturesPositions(),
    readPendingOrders: () => readAllPages({
      readPage: query => broker.getFuturesPendingOrders(query),
      readItems: result => result.data?.orders,
      expectedTotal: true,
    }),
    readPendingConditionalOrders: () => readAllPages({
      readPage: query => broker.getFuturesPendingTpSlOrders(query),
      readItems: result => result.data,
      expectedTotal: false,
    }),
    readMarketRules: input => broker.getSymbolFilters(input),
    readMarketPrices: input => broker.getPrices(input),
    readTradingSettings: input => broker.getFuturesTradingSettings(input),
    subscribePrivateUpdates: input => broker.subscribeForUserData(input),
    acknowledgeUserDataReconciliation: input => broker.acknowledgeUserDataReconciliation(input),
    findOrderByClientId: input => broker.getCanonicalOrder(input),
    submitOrder: input => broker.createFuturesOrder(input),
  }
}

export function createBitunixFuturesTradingConsoleAdapter({
  env = process.env,
  logger,
  brokerFactory = ({ config }) => new BitunixFuturesBroker({ config, logger }),
} = {}) {
  let configuration
  try {
    configuration = resolveConfiguration({ env })
  } catch (error) {
    return createUnavailable(`Bitunix Futures trading console configuration is invalid: ${safeMessage(error?.message)}`)
  }
  if (!configuration.config) return createUnavailable(configuration.reason)
  try {
    const broker = brokerFactory({ config: configuration.config, logger })
    const port = createBitunixFuturesPort({ broker })
    const console = createFuturesTradingConsole({
      port,
      allowLiveOrderMutations: configuration.allowLiveOrderMutations,
    })
    return Object.freeze({
      ...console,
      getWorkspace: async input => {
        const result = await console.getWorkspace(input)
        if (result?.ok !== true) return result
        return { ...result, data: { ...result.data, provider: "bitunix" } }
      },
    })
  } catch (error) {
    return createUnavailable(`Bitunix Futures trading console could not be initialized: ${safeMessage(error?.message)}`)
  }
}
