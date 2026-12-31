import {
  readBitunixPendingConditionalOrders,
  readBitunixPendingOrders,
} from "./bitunix-futures-pending-order-reader.js"

function normalizeProviderResult(result) {
  if (result?.ok === true || !Array.isArray(result?.errors)) {
    return result
  }
  return {
    ...result,
    errors: result.errors.map(error => ({
      name: error?.name ?? "Error",
      code: "TRADING_CONSOLE_PROVIDER_OPERATION_FAILED",
      message: error?.message ?? "The Futures provider operation failed.",
    })),
  }
}

async function readProviderOperation(operation) {
  try {
    return normalizeProviderResult(await operation())
  } catch (error) {
    return {
      ok: false,
      errors: [{
        name: error?.name ?? "Error",
        code: "TRADING_CONSOLE_PROVIDER_OPERATION_FAILED",
        message: error?.message ?? "The Futures provider operation failed.",
      }],
    }
  }
}

function notImplemented(operation) {
  return {
    ok: false,
    errors: [{
      code: "NOT_IMPLEMENTED",
      message: "Bitunix Futures " + operation + " is not implemented by this provider adapter.",
    }],
  }
}

export function createBitunixFuturesPort({ broker }) {
  return {
    environment: "live",
    connect: () => broker.connect(),
    disconnect: () => broker.disconnect(),
    get isPrivateSessionReady() { return broker.isUserDataReady === true },
    listTradableMarkets: () => readProviderOperation(() => broker.getExchangeMarkets()),
    readBalances: () => readProviderOperation(() => broker.getBalances({ marginCoin: "USDT" })),
    readPositions: () => readProviderOperation(() => broker.getFuturesPositions()),
    readPendingOrders: () => readProviderOperation(() => readBitunixPendingOrders({ broker })),
    readPendingConditionalOrders: () => readProviderOperation(() => readBitunixPendingConditionalOrders({ broker })),
    listMergeableOrders: () => notImplemented("mergeable-order listing"),
    readOrders: () => notImplemented("authoritative order readback"),
    cancelOrder: () => notImplemented("order cancellation for merge"),
    readMarketRules: input => readProviderOperation(() => broker.getSymbolFilters(input)),
    readMarketPrices: input => readProviderOperation(() => broker.getPrices(input)),
    readTradingSettings: input => readProviderOperation(() => broker.getFuturesTradingSettings(input)),
    subscribePrivateUpdates: input => readProviderOperation(() => broker.subscribeForUserData(input)),
    acknowledgeUserDataReconciliation: input => readProviderOperation(() => broker.acknowledgeUserDataReconciliation(input)),
    findOrderByClientId: input => readProviderOperation(() => broker.getCanonicalOrder(input)),
    submitOrder: input => readProviderOperation(() => broker.createFuturesOrder(input)),
  }
}
