const mergeStatesByRuntime = new WeakMap()

function readCapability(read) {
  try {
    return read() === true
  } catch {
    return false
  }
}

export function getMergeState(runtime) {
  let mergeState = mergeStatesByRuntime.get(runtime)
  if (!mergeState) {
    mergeState = {
      inProgress: false,
      outcomeUnknown: false,
      unknownSymbol: null,
      unknownSourceOrderIds: [],
    }
    mergeStatesByRuntime.set(runtime, mergeState)
  }
  return mergeState
}

export function createStatus({ brokerPort, identity, allowOrderMutations, mergeState }) {
  const userDataReady = typeof brokerPort.isUserDataReady === "function"
    ? readCapability(() => brokerPort.isUserDataReady())
    : readCapability(() => brokerPort.isMutationReady())
  const mutationReady = readCapability(() => brokerPort.isMutationReady()) && allowOrderMutations
  let orderMutationState = "BLOCKED"
  if (mergeState.outcomeUnknown) {
    orderMutationState = "RECONCILIATION_REQUIRED"
  } else if (mergeState.inProgress) {
    orderMutationState = "IN_PROGRESS"
  } else if (mutationReady) {
    orderMutationState = "READY"
  }
  return {
    available: true,
    provider: "binance",
    marketType: "spot",
    environment: identity.environment,
    providerInstanceId: identity.providerInstanceId,
    accountId: identity.accountId,
    userDataReady,
    orderMutationAuthorized: allowOrderMutations,
    orderMutationState,
  }
}

function marketCatalogFailure(error) {
  return {
    ok: false,
    error: {
      code: error?.errors?.[0]?.code ?? "BINANCE_SPOT_MERGE_MARKET_CATALOG_UNAVAILABLE",
      message: error?.errors?.[0]?.message ?? "The Binance Spot market catalog could not be verified.",
    },
  }
}

async function readMarketCatalog({ brokerPort }) {
  let markets
  try {
    markets = await brokerPort.getExchangeMarkets()
  } catch (cause) {
    return {
      ok: false,
      error: {
        code: "BINANCE_SPOT_MERGE_MARKET_CATALOG_UNAVAILABLE",
        message: "The Binance Spot market catalog could not be loaded.",
        cause,
      },
    }
  }
  if (markets?.ok !== true || !Array.isArray(markets.data)) {
    return marketCatalogFailure(markets)
  }
  return {
    ok: true,
    data: markets,
  }
}

async function readMergeableOrders({ workspaceMerger, symbol }) {
  if (typeof symbol !== "string" || !symbol.trim()) {
    return {
      ok: true,
      data: {
        ok: true,
        data: [],
      },
    }
  }
  const result = await workspaceMerger.listMergeableOrders({
    symbol: symbol.trim().toUpperCase(),
  })
  if (result?.ok !== true || !Array.isArray(result.data)) {
    return {
      ok: false,
      error: {
        code: result?.errors?.[0]?.code ?? "BINANCE_SPOT_MERGE_ORDERS_UNAVAILABLE",
        message: result?.errors?.[0]?.message ?? "Binance mergeable orders could not be verified.",
      },
    }
  }
  return {
    ok: true,
    data: result,
  }
}

function createWorkspaceData({ markets, mergeableOrders, status, identity }) {
  return {
    provider: "binance",
    marketType: "spot",
    providerInstanceId: identity.providerInstanceId,
    accountId: identity.accountId,
    environment: identity.environment,
    connected: true,
    userDataReady: status.userDataReady,
    userDataStatus: {
      state: status.userDataReady ? "ready" : "not_ready",
    },
    allowLiveOrderMutations: status.orderMutationAuthorized,
    orderMutationState: status.orderMutationState,
    mergeAvailable: true,
    reconciliationSupported: false,
    data: {
      markets,
      mergeableOrders,
    },
    observedAt: new Date().toISOString(),
  }
}

export async function createWorkspaceSnapshot({
  brokerPort,
  workspaceMerger,
  identity,
  allowOrderMutations,
  mergeState,
  symbol,
}) {
  const marketResult = await readMarketCatalog({ brokerPort })
  if (marketResult.ok !== true) {
    return marketResult
  }
  const ordersResult = await readMergeableOrders({
    workspaceMerger,
    symbol,
  })
  if (ordersResult.ok !== true) {
    return ordersResult
  }
  const status = createStatus({
    brokerPort,
    identity,
    allowOrderMutations,
    mergeState,
  })
  return {
    ok: true,
    data: createWorkspaceData({
      markets: marketResult.data,
      mergeableOrders: ordersResult.data,
      status,
      identity,
    }),
  }
}

function resolveAccountAdapter({ availableAdapters, input }) {
  return availableAdapters.find(adapter => {
    const status = adapter.getStatus()
    return status.providerInstanceId === input?.providerInstanceId
      && status.accountId === input?.accountId
      && status.environment === input?.environment
  })
}

function aggregateAccountStatuses({ availableAdapters }) {
  return availableAdapters.map(adapter => adapter.getStatus())
}

async function listAcrossAccounts({ availableAdapters, input }) {
  const results = await Promise.all(availableAdapters.map(adapter =>
    adapter.listMergeableOrders(input)))
  const failed = results.find(result => result?.ok !== true || !Array.isArray(result.data))
  if (failed) {
    return failed
  }
  return {
    ok: true,
    data: results.flatMap(result => result.data),
  }
}

function accountSelectionFailure() {
  return {
    ok: false,
    error: {
      code: "BINANCE_SPOT_ACCOUNT_SELECTION_REQUIRED",
      message: "The Trading page supports one active Binance Spot account. Use Open Orders to merge across multiple Binance accounts.",
    },
  }
}

function createAggregateAdapter({ availableAdapters, accountScopeFailure }) {
  const resolve = input => resolveAccountAdapter({
    availableAdapters,
    input,
  })
  return Object.freeze({
    available: availableAdapters.length > 0,
    provider: "binance",
    marketType: "spot",
    getWorkspace: async () => accountSelectionFailure(),
    getStatus: () => Object.freeze({
      available: availableAdapters.length > 0,
      provider: "binance",
      marketType: "spot",
      accounts: aggregateAccountStatuses({ availableAdapters }),
    }),
    listMergeableOrders: input => listAcrossAccounts({
      availableAdapters,
      input,
    }),
    previewMergeOrders: async input => {
      const adapter = resolve(input)
      return adapter ? adapter.previewMergeOrders(input) : accountScopeFailure()
    },
    mergeOrders: async input => {
      const adapter = resolve(input)
      return adapter ? adapter.mergeOrders(input) : accountScopeFailure()
    },
    close: async () => {
      await Promise.all(availableAdapters.map(adapter => adapter.close?.()))
    },
  })
}

export function createMultiAccountAdapter({ runtime, env, logger, createAdapter, accountScopeFailure }) {
  const runtimes = runtime.accountRuntimes.filter(accountRuntime =>
    accountRuntime?.providerType === "binance"
      && typeof accountRuntime.getTradingConsoleMergePort === "function")
  const adapters = runtimes.map(accountRuntime => createAdapter({
    runtime: accountRuntime,
    env,
    logger,
  }))
  const availableAdapters = adapters.filter(adapter => adapter.available === true)
  if (availableAdapters.length === 1) {
    return availableAdapters[0]
  }
  return createAggregateAdapter({
    availableAdapters,
    accountScopeFailure,
  })
}
