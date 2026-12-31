/**
 * @typedef {{ ok: boolean, data?: unknown, errors?: Array<{ name?: string, code?: string, message?: string }> }} FuturesPortResult
 */

/** @typedef {FuturesPortResult | Promise<FuturesPortResult>} FuturesPortOperation */

/**
 * Provider-neutral application boundary for the manual Futures Trading Console.
 *
 * The adapter owns all provider protocol, response mapping, authentication and pagination.
 * Pending-order methods return complete bounded snapshots, never provider pages.
 *
 * @typedef {Object} FuturesTradingConsolePort
 * @property {() => void | Promise<void>} connect
 * @property {() => Promise<void>} disconnect
 * @property {"live" | "testnet"} environment
 * @property {boolean} isPrivateSessionReady
 * @property {() => FuturesPortOperation} listTradableMarkets
 * @property {() => FuturesPortOperation} readBalances
 * @property {() => FuturesPortOperation} readPositions
 * @property {() => FuturesPortOperation} readPendingOrders
 * @property {() => FuturesPortOperation} readPendingConditionalOrders
 * @property {(input: { symbol: string }) => FuturesPortOperation} [listMergeableOrders]
 * @property {(input: { sourceOrderIds: string[] }) => FuturesPortOperation} [readOrders]
 * @property {(input: { brokerOrderId: string, symbol: string }) => FuturesPortOperation} [cancelOrder]
 * @property {(input: { symbol: string }) => FuturesPortOperation} readMarketRules
 * @property {(input: { symbol: string }) => FuturesPortOperation} readMarketPrices
 * @property {(input: { symbols: string[] }) => FuturesPortOperation} readTradingSettings
 * @property {(handlers: { onObservation: (observation: unknown) => void, onStatus: (status: unknown) => void }) => FuturesPortOperation} subscribePrivateUpdates
 * @property {(input: { reconciliationCompleted: boolean }) => FuturesPortOperation} acknowledgeUserDataReconciliation
 * @property {(input: { symbol: string, clientOrderId: string }) => FuturesPortOperation} findOrderByClientId
 * @property {(input: Record<string, unknown>) => FuturesPortOperation} submitOrder
 */

import { createOrderSubmitter } from "./create-futures-order-submitter.js"
import { createOrderMerger } from "./merge-orders/create-order-merger.js"
import { resultError, safeMessage, sanitizeResult, TradingConsoleMarketError } from "./trading-console-result-boundary.js"

const SYMBOL_PATTERN = /^[A-Z0-9]{2,30}$/
const TERMINAL_ORDER_STATUSES = new Set(["FILLED", "CANCELED", "EXPIRED"])
const REQUIRED_RECONCILIATION_READS = Object.freeze([
  ["balances", (port) => port.readBalances()],
  ["positions", (port) => port.readPositions()],
  ["orders", (port) => port.readPendingOrders()],
  ["tpSlOrders", (port) => port.readPendingConditionalOrders()],
])

function createState() {
  return {
    connected: false,
    unsubscribeUserData: undefined,
    userDataStatus: null,
    startupError: null,
    observationCount: 0,
    orderMutationState: "RECONCILIATION_REQUIRED",
    unresolvedOrderClientId: undefined,
    unresolvedOrderSymbol: undefined,
    selectedSymbol: undefined,
    availableSymbols: [],
    startupPromise: undefined,
  }
}

function normalizeSymbol(value) {
  if (typeof value !== "string") {
    throw new TypeError("A Futures market symbol is required")
  }
  const symbol = value.trim().toUpperCase()
  if (!SYMBOL_PATTERN.test(symbol)) {
    throw new TypeError("Futures market symbol must contain only letters and digits")
  }
  return symbol
}

async function loadMarketCatalog({ port, state }) {
  const result = await port.listTradableMarkets()
  if (result?.ok !== true || !Array.isArray(result.data)) {
    throw resultError({
      result,
      operation: "active Futures market catalog",
    })
  }
  const markets = result.data.map((market) => ({
    symbol: normalizeSymbol(market?.symbol),
  }))
  const symbols = markets.map((market) => market.symbol)
  if (new Set(symbols).size !== symbols.length) {
    throw new TradingConsoleMarketError({
      code: "HARVESTER_TRADING_CONSOLE_MARKET_CATALOG_INVALID",
      message: "The Futures market catalog contains duplicate symbols.",
    })
  }
  state.availableSymbols = symbols
  return {
    ...result,
    data: markets,
  }
}

function resolveAvailableSymbol({ symbol, state }) {
  const normalizedSymbol = normalizeSymbol(symbol)
  if (!state.availableSymbols.includes(normalizedSymbol)) {
    throw new TradingConsoleMarketError({
      code: "HARVESTER_TRADING_CONSOLE_MARKET_UNAVAILABLE",
      message: `Futures market ${normalizedSymbol} is not currently OPEN and API-tradable.`,
    })
  }
  return normalizedSymbol
}

function defaultMarketSymbol({ symbols }) {
  return symbols[0]
}

function createPrivateSession({
    port,
    state,
  }) {
  const onObservation = () => {
    state.observationCount += 1
  }
  const onStatus = (status) => {
    state.userDataStatus = status
  }
  return async function ensurePrivateSession() {
    if (state.unsubscribeUserData) {
      return
    }
    const subscription = await port.subscribePrivateUpdates({
      onObservation,
      onStatus,
    })
    if (subscription?.ok !== true) {
      throw resultError({
        result: subscription,
        operation: "private user-data subscription",
      })
    }
    state.unsubscribeUserData = subscription.data.unsubscribe
  }
}

async function reconcileBrokerResources({ port }) {
  const results = {}
  for (const [name, read] of REQUIRED_RECONCILIATION_READS) {
    const result = await read(port)
    results[name] = result
    if (result?.ok !== true) {
      throw resultError({
        result,
        operation: name,
      })
    }
  }
  const acknowledgement = await port.acknowledgeUserDataReconciliation({
    reconciliationCompleted: true,
  })
  if (acknowledgement?.ok !== true) {
    throw resultError({
      result: acknowledgement,
      operation: "user-data reconciliation acknowledgement",
    })
  }
  return results
}

async function resolveUnresolvedOrder({ port, state }) {
  const clientOrderId = state.unresolvedOrderClientId
  if (!clientOrderId) {
    return {
      ok: true,
      data: undefined,
    }
  }
  const orderResult = await port.findOrderByClientId({
    symbol: state.unresolvedOrderSymbol,
    clientOrderId,
  })
  if (orderResult?.ok !== true) {
    return {
      ok: false,
      error: {
        code: "TRADING_CONSOLE_ORDER_OUTCOME_UNRESOLVED",
        message: safeMessage(
          orderResult?.errors?.[0]?.message
            ?? "The previous order outcome could not be verified by client ID.",
        ),
      },
    }
  }
  const status = orderResult.data?.status
  if (!TERMINAL_ORDER_STATUSES.has(status)) {
    return {
      ok: false,
      error: {
        code: "TRADING_CONSOLE_ORDER_STILL_ACTIVE",
        message: `The previous order remains ${status ?? "UNKNOWN"}; keep the order gate closed until its exchange status is terminal.`,
      },
    }
  }
  state.unresolvedOrderClientId = undefined
  state.unresolvedOrderSymbol = undefined
  return {
    ok: true,
    data: {
      clientOrderId,
      status,
    },
  }
}

function reconciliationFailure({ code, message }) {
  return {
    ok: false,
    error: {
      code,
      message,
    },
  }
}

async function performPrivateSessionReconciliation({
  port,
  state,
  ensurePrivateSession,
  symbol,
}) {
  await ensurePrivateSession()
  await loadMarketCatalog({
    port,
    state,
  })
  const selectedSymbol = resolveAvailableSymbol({
    symbol: symbol ?? state.selectedSymbol,
    state,
  })
  if (state.selectedSymbol !== selectedSymbol) {
    state.orderMutationState = "RECONCILIATION_REQUIRED"
  }
  await reconcileBrokerResources({ port })
  state.selectedSymbol = selectedSymbol
  const orderResolution = await resolveUnresolvedOrder({
    port,
    state,
  })
  if (!orderResolution.ok) {
    state.startupError = orderResolution.error
    state.orderMutationState = "RECONCILIATION_REQUIRED"
    return orderResolution
  }
  state.startupError = null
  state.orderMutationState = "READY"
  return {
    ok: true,
    data: {
      reconciled: true,
      userDataReady: port.isPrivateSessionReady === true,
      ...(orderResolution.data === undefined
        ? {}
        : { resolvedOrder: orderResolution.data }),
      observedAt: new Date().toISOString(),
    },
  }
}

async function reconcilePrivateSession({
  port,
  state,
  ensurePrivateSession,
  symbol,
}) {
  if (state.orderMutationState === "SUBMITTING") {
    return reconciliationFailure({
      code: "TRADING_CONSOLE_ORDER_SUBMISSION_IN_PROGRESS",
      message: "Wait for the in-flight order submission to finish before reconciling the private session.",
    })
  }
  if (!state.connected) {
    return reconciliationFailure({
      code: "TRADING_CONSOLE_NOT_CONNECTED",
      message: "Futures port is not connected.",
    })
  }
  try {
    return await performPrivateSessionReconciliation({
      port,
      state,
      ensurePrivateSession,
      symbol,
    })
  } catch (error) {
    state.startupError = error
    state.orderMutationState = "RECONCILIATION_REQUIRED"
    return {
      ok: false,
      error: {
        code: error?.code ?? "TRADING_CONSOLE_RECONCILIATION_FAILED",
        message: safeMessage(error?.message ?? "Private account reconciliation failed."),
      },
    }
  }
}

function createReconciliation({ port, state, ensurePrivateSession }) {
  return {
    reconcile: () => reconcileBrokerResources({ port }),
    reconcilePrivateSession: (input = {}) => reconcilePrivateSession({
      port,
      state,
      ensurePrivateSession,
      symbol: input.symbol,
    }),
  }
}

function createStatusReader({ port, state, allowLiveOrderMutations }) {
  return function getStatus() {
    return {
      available: true,
      connected: state.connected,
      userDataReady: port.isPrivateSessionReady === true,
      allowLiveOrderMutations,
      orderMutationState: state.orderMutationState,
      userDataStatus: state.userDataStatus,
      observationCount: state.observationCount,
      selectedSymbol: state.selectedSymbol,
      availableSymbols: [...state.availableSymbols],
      startupError: state.startupError
        ? {
          code: state.startupError.code ?? "TRADING_CONSOLE_STARTUP_FAILED",
          message: safeMessage(state.startupError.message),
        }
        : null,
    }
  }
}

function disconnectedWorkspace(state) {
  return {
    ok: false,
    error: {
      code: "TRADING_CONSOLE_NOT_CONNECTED",
      message: safeMessage(
        state.startupError?.message ?? "Futures port is not connected.",
      ),
    },
  }
}

function recordReadFailure({
      name,
      error,
      data,
      errors,
    }) {
  const failure = {
    code: error?.code ?? "TRADING_CONSOLE_READ_FAILED",
    message: safeMessage(error?.message ?? "Read failed"),
  }
  data[name] = {
    ok: false,
    errors: [failure],
  }
  errors.push({
    operation: name,
    ...failure,
  })
}

function serializeWorkspaceResource({ name, result }) {
  const sanitized = sanitizeResult(result)
  if (name !== "balances" || result?.ok !== true || !Array.isArray(result.data)) {
    return sanitized
  }
  return {
    ...sanitized,
    data: result.data.map((balance) => {
      const value = balance?.value
      return value && typeof value === "object" && !Array.isArray(value) ? value : balance
    }),
  }
}

async function readWorkspaceResource({ name, read, data, errors }) {
  try {
    const result = await read()
    data[name] = serializeWorkspaceResource({
      name,
      result,
    })
    if (result?.ok !== true) {
      errors.push({
        operation: name,
        code: result?.errors?.[0]?.code ?? "TRADING_CONSOLE_READ_FAILED",
        message: safeMessage(result?.errors?.[0]?.message ?? "Read failed"),
      })
    }
  } catch (error) {
    recordReadFailure({
      name,
      error,
      data,
      errors,
    })
  }
}

async function readWorkspaceData({ port, selectedSymbol, markets, listMergeableOrders }) {
  const reads = [
    ["markets", async () => markets],
    ["symbolFilters", () => port.readMarketRules({ symbol: selectedSymbol })],
    ["prices", () => port.readMarketPrices({ symbol: selectedSymbol })],
    ...REQUIRED_RECONCILIATION_READS.map(([name, read]) => [
      name,
      () => read(port),
    ]),
    ["tradingSettings", () => port.readTradingSettings({ symbols: [selectedSymbol] })],
  ]
  const data = {}
  const errors = []
  for (const [name, read] of reads) {
    await readWorkspaceResource({
      name,
      read,
      data,
      errors,
    })
  }
  if (typeof listMergeableOrders === "function") {
    await readWorkspaceResource({
      name: "mergeableOrders",
      read: () => listMergeableOrders({ symbol: selectedSymbol }),
      data,
      errors: [],
    })
  }
  return {
    data,
    errors,
  }
}

async function resolveWorkspaceMarket({ port, state, symbol }) {
  try {
    const markets = await loadMarketCatalog({
      port,
      state,
    })
    const selectedSymbol = resolveAvailableSymbol({
      symbol: symbol ?? state.selectedSymbol,
      state,
    })
    return {
      ok: true,
      markets,
      selectedSymbol,
    }
  } catch (error) {
    state.orderMutationState = "RECONCILIATION_REQUIRED"
    return {
      ok: false,
      error: {
        code: error?.code ?? "TRADING_CONSOLE_MARKET_SELECTION_INVALID",
        message: safeMessage(error?.message),
      },
    }
  }
}

function createWorkspaceReader({
  port,
  state,
  getStatus,
  allowLiveOrderMutations,
  listMergeableOrders,
}) {
  async function getWorkspace({ symbol } = {}) {
    if (!state.connected) {
      return disconnectedWorkspace(state)
    }
    const selection = await resolveWorkspaceMarket({
      port,
      state,
      symbol,
    })
    if (!selection.ok) {
      return selection
    }
    if (state.selectedSymbol !== selection.selectedSymbol) {
      state.orderMutationState = "RECONCILIATION_REQUIRED"
    }
    state.selectedSymbol = selection.selectedSymbol
    const { data, errors } = await readWorkspaceData({
      port,
      selectedSymbol: selection.selectedSymbol,
      markets: selection.markets,
      listMergeableOrders,
    })
    if (errors.length > 0) {
      state.orderMutationState = "RECONCILIATION_REQUIRED"
    }
    return {
      ok: true,
      data: {
                marketType: "futures",
        symbol: selection.selectedSymbol,
        environment: port.environment,
        connected: state.connected,
        userDataReady: port.isPrivateSessionReady === true,
        userDataStatus: state.userDataStatus,
        observationCount: state.observationCount,
        allowLiveOrderMutations,
        orderMutationState: state.orderMutationState,
        mergeAvailable: typeof listMergeableOrders === "function",
        data,
        errors,
        observedAt: new Date().toISOString(),
        status: getStatus(),
      },
    }
  }
  return getWorkspace
}

function createLifecycle({ port, state, ensurePrivateSession, reconcile }) {
  async function start() {
    if (state.startupPromise) {
      return state.startupPromise
    }
    state.startupPromise = (async () => {
      try {
        await port.connect()
        state.connected = true
        await loadMarketCatalog({
          port,
          state,
        })
        if (state.availableSymbols.length === 0) {
          throw new TradingConsoleMarketError({
            code: "HARVESTER_TRADING_CONSOLE_NO_TRADABLE_MARKETS",
            message: "No Futures markets are currently OPEN and API-tradable.",
          })
        }
        state.selectedSymbol = defaultMarketSymbol({
          symbols: state.availableSymbols,
        })
        await ensurePrivateSession()
        await reconcile({ symbol: state.selectedSymbol })
        return true
      } catch (error) {
        state.startupError = error
        return false
      }
    })()
    return state.startupPromise
  }

  async function close() {
    try {
      await state.unsubscribeUserData?.()
    } finally {
      state.unsubscribeUserData = undefined
      if (state.connected) {
        await port.disconnect()
      }
      state.connected = false
    }
  }
  return {
    start,
    close,
  }
}

function createMerger({ port, state, allowLiveOrderMutations }) {
  const requiredMethods = [
    "readOrders",
    "listMergeableOrders",
    "readMarketRules",
    "cancelOrder",
    "submitOrder",
  ]
  const available = requiredMethods.every(method => typeof port[method] === "function")
  if (!available) {
    return null
  }
  return createOrderMerger({
    port: {
      readOrders: input => port.readOrders(input),
      listMergeableOrders: input => port.listMergeableOrders(input),
      readMarketRules: input => port.readMarketRules(input),
      cancelOrder: input => port.cancelOrder(input),
      submitOrder: input => port.submitOrder(input),
      isMutationReady: () => allowLiveOrderMutations
        && state.connected
        && state.orderMutationState === "READY"
        && port.isPrivateSessionReady === true,
    },
  })
}

/** @param {{ port: FuturesTradingConsolePort, allowLiveOrderMutations?: boolean }} options */
export function createFuturesTradingConsole({
  port,
  allowLiveOrderMutations = false,
} = {}) {
  if (!port || typeof port.connect !== "function") {
    throw new TypeError("A Futures application port is required")
  }
  const state = createState()
  const ensurePrivateSession = createPrivateSession({
    port,
    state,
  })
  const reconciliation = createReconciliation({
    port,
    state,
    ensurePrivateSession,
  })
  const getStatus = createStatusReader({
    port,
    state,
    allowLiveOrderMutations,
  })
  const merger = createMerger({
    port,
    state,
    allowLiveOrderMutations,
  })
  const getWorkspace = createWorkspaceReader({
    port,
    state,
    getStatus,
    allowLiveOrderMutations,
    listMergeableOrders: merger?.listMergeableOrders,
  })
  const placeOrder = createOrderSubmitter({
    port,
    state,
    allowLiveOrderMutations,
  })
  const lifecycle = createLifecycle({
    port,
    state,
    ensurePrivateSession,
    reconcile: reconciliation.reconcile,
  })
  return Object.freeze({
    available: true,
    start: lifecycle.start,
    getStatus,
    getWorkspace,
    reconcile: reconciliation.reconcilePrivateSession,
    placeOrder,
    ...(merger === null ? {} : {
      previewMergeOrders: merger.previewOrders,
      mergeOrders: merger.mergeOrders,
    }),
    close: lifecycle.close,
  })
}
