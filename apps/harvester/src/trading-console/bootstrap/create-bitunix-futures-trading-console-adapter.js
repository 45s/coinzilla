import { BitunixFuturesBroker, BitunixFuturesConfig } from "@coinzilla/brokers"
import { createFuturesTradingConsole } from "../use-cases/create-futures-trading-console.js"
import { readBitunixPendingConditionalOrders, readBitunixPendingOrders } from "../infrastructure/bitunix-futures-pending-order-reader.js"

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


function createBitunixFuturesPort({ broker }) {
  return {
    connect: () => broker.connect(),
    disconnect: () => broker.disconnect(),
    get isPrivateSessionReady() { return broker.isUserDataReady === true },
    listTradableMarkets: () => broker.getExchangeMarkets(),
    readBalances: ({ assetCode }) => broker.getBalances({ marginCoin: assetCode }),
    readPositions: () => broker.getFuturesPositions(),
    readPendingOrders: () => readBitunixPendingOrders({ broker }),
    readPendingConditionalOrders: () => readBitunixPendingConditionalOrders({ broker }),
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
