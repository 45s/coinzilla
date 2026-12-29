import { SystemCustomError } from "@coinzilla/utils"

class BitunixFuturesTradingConsoleOperationError extends SystemCustomError {
  constructor({ operation, cause } = {}) {
    super(`Bitunix Futures ${operation} did not complete successfully`, {
      code: "HARVESTER_BITUNIX_FUTURES_CONSOLE_OPERATION_FAILED",
      ...(cause === undefined ? {} : { cause }),
      context: { operation },
    })
  }
}

const SYMBOL_PATTERN = /^[A-Z0-9]{2,30}$/
const TERMINAL_ORDER_STATUSES = new Set(["FILLED", "CANCELED", "EXPIRED"])
const RECONCILIATION_PAGE_SIZE = 100
const MAX_RECONCILIATION_PAGES = 100
const REQUIRED_RECONCILIATION_READS = Object.freeze([
  ["balances", (broker) => broker.getBalances({ marginCoin: "USDT" })],
  ["positions", (broker) => broker.getFuturesPositions()],
  ["orders", readAllPendingOrders],
  ["tpSlOrders", readAllPendingTpSlOrders],
])

function failedRead(message) {
  return {
    ok: false,
    errors: [new Error(message)],
  }
}

async function readAllPendingOrders(broker) {
  const orders = []
  let expectedTotal
  let skip = 0
  for (let page = 0; page < MAX_RECONCILIATION_PAGES; page += 1) {
    const result = await broker.getFuturesPendingOrders({
      limit: RECONCILIATION_PAGE_SIZE,
      skip,
    })
    if (result?.ok !== true) {
      return result
    }
    const pageData = result.data
    if (!Array.isArray(pageData?.orders)
      || !Number.isSafeInteger(pageData.total)
      || pageData.total < 0
      || pageData.orders.length > RECONCILIATION_PAGE_SIZE) {
      return failedRead("Bitunix Futures pending-order reconciliation returned an invalid page.")
    }
    if (expectedTotal === undefined) {
      expectedTotal = pageData.total
    } else if (pageData.total !== expectedTotal) {
      return failedRead("Bitunix Futures pending-order count changed during account reconciliation.")
    }
    orders.push(...pageData.orders)
    if (orders.length > expectedTotal) {
      return failedRead("Bitunix Futures pending-order pages exceeded the reported account total.")
    }
    if (orders.length === expectedTotal) {
      return {
        ok: true,
        data: orders,
      }
    }
    if (pageData.orders.length === 0) {
      return failedRead("Bitunix Futures pending-order pages ended before the reported account total.")
    }
    skip += pageData.orders.length
  }
  return failedRead("Bitunix Futures pending-order reconciliation exceeded its bounded page limit.")
}

async function readAllPendingTpSlOrders(broker) {
  const orders = []
  let skip = 0
  for (let page = 0; page < MAX_RECONCILIATION_PAGES; page += 1) {
    const result = await broker.getFuturesPendingTpSlOrders({
      limit: RECONCILIATION_PAGE_SIZE,
      skip,
    })
    if (result?.ok !== true) {
      return result
    }
    if (!Array.isArray(result.data) || result.data.length > RECONCILIATION_PAGE_SIZE) {
      return failedRead("Bitunix Futures pending TP/SL reconciliation returned an invalid page.")
    }
    orders.push(...result.data)
    if (result.data.length < RECONCILIATION_PAGE_SIZE) {
      return {
        ok: true,
        data: orders,
      }
    }
    skip += result.data.length
  }
  return failedRead("Bitunix Futures pending TP/SL reconciliation exceeded its bounded page limit.")
}

function safeMessage(value) {
  return String(value ?? "Bitunix Futures operation failed").replace(
    /(api[_-]?key|api[_-]?secret|signature|secret)\s*[:=]\s*[^\s,;]+/gi,
    "$1=[REDACTED]",
  )
}

function sanitizeResult(result) {
  if (!Array.isArray(result?.errors)) {
    return result
  }
  return {
    ...result,
    errors: result.errors.map((error) => ({
      name: error?.name ?? "Error",
      code: error?.code ?? "BITUNIX_FUTURES_REQUEST_FAILED",
      message: safeMessage(error?.message),
    })),
  }
}

function resultError({ result, operation }) {
  return result?.errors?.[0]
    ?? new BitunixFuturesTradingConsoleOperationError({
      operation,
      cause: result?.error,
    })
}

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

async function loadMarketCatalog({ broker, state }) {
  const result = await broker.getExchangeMarkets()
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
    throw new TypeError("Bitunix Futures market catalog contains duplicate symbols")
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
    throw new TypeError(
      `Bitunix Futures market ${normalizedSymbol} is not currently OPEN and API-tradable.`,
    )
  }
  return normalizedSymbol
}

function defaultMarketSymbol({ symbols }) {
  return symbols[0]
}

function createPrivateSession({
    broker,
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
    const subscription = await broker.subscribeForUserData({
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

async function reconcileBrokerResources({ broker }) {
  const results = {}
  for (const [name, read] of REQUIRED_RECONCILIATION_READS) {
    const result = await read(broker)
    results[name] = result
    if (result?.ok !== true) {
      throw resultError({
        result,
        operation: name,
      })
    }
  }
  const acknowledgement = await broker.acknowledgeUserDataReconciliation({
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

async function resolveUnresolvedOrder({ broker, state }) {
  const clientOrderId = state.unresolvedOrderClientId
  if (!clientOrderId) {
    return {
      ok: true,
      data: undefined,
    }
  }
  const orderResult = await broker.getCanonicalOrder({
    symbol: state.unresolvedOrderSymbol,
    clientOrderId,
  })
  if (orderResult?.ok !== true) {
    return {
      ok: false,
      error: {
        code: "BITUNIX_FUTURES_ORDER_OUTCOME_UNRESOLVED",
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
        code: "BITUNIX_FUTURES_ORDER_STILL_ACTIVE",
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
  broker,
  state,
  ensurePrivateSession,
  symbol,
}) {
  await ensurePrivateSession()
  await loadMarketCatalog({
    broker,
    state,
  })
  const selectedSymbol = resolveAvailableSymbol({
    symbol: symbol ?? state.selectedSymbol,
    state,
  })
  if (state.selectedSymbol !== selectedSymbol) {
    state.orderMutationState = "RECONCILIATION_REQUIRED"
  }
  await reconcileBrokerResources({ broker })
  state.selectedSymbol = selectedSymbol
  const orderResolution = await resolveUnresolvedOrder({
    broker,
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
      userDataReady: broker.isUserDataReady === true,
      ...(orderResolution.data === undefined
        ? {}
        : { resolvedOrder: orderResolution.data }),
      observedAt: new Date().toISOString(),
    },
  }
}

async function reconcilePrivateSession({
  broker,
  state,
  ensurePrivateSession,
  symbol,
}) {
  if (state.orderMutationState === "SUBMITTING") {
    return reconciliationFailure({
      code: "BITUNIX_FUTURES_ORDER_SUBMISSION_IN_PROGRESS",
      message: "Wait for the in-flight order submission to finish before reconciling the private session.",
    })
  }
  if (!state.connected) {
    return reconciliationFailure({
      code: "BITUNIX_FUTURES_NOT_CONNECTED",
      message: "Bitunix Futures broker is not connected.",
    })
  }
  try {
    return await performPrivateSessionReconciliation({
      broker,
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
        code: error?.code ?? "BITUNIX_FUTURES_RECONCILIATION_FAILED",
        message: safeMessage(error?.message ?? "Private account reconciliation failed."),
      },
    }
  }
}

function createReconciliation({ broker, state, ensurePrivateSession }) {
  return {
    reconcile: () => reconcileBrokerResources({ broker }),
    reconcilePrivateSession: (input = {}) => reconcilePrivateSession({
      broker,
      state,
      ensurePrivateSession,
      symbol: input.symbol,
    }),
  }
}

function createStatusReader({ broker, state, allowLiveOrderMutations }) {
  return function getStatus() {
    return {
      available: true,
      connected: state.connected,
      userDataReady: broker.isUserDataReady === true,
      allowLiveOrderMutations,
      orderMutationState: state.orderMutationState,
      userDataStatus: state.userDataStatus,
      observationCount: state.observationCount,
      selectedSymbol: state.selectedSymbol,
      availableSymbols: [...state.availableSymbols],
      startupError: state.startupError
        ? {
          code: state.startupError.code ?? "BITUNIX_FUTURES_STARTUP_FAILED",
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
      code: "BITUNIX_FUTURES_NOT_CONNECTED",
      message: safeMessage(
        state.startupError?.message ?? "Bitunix Futures broker is not connected.",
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
    code: error?.code ?? "BITUNIX_FUTURES_READ_FAILED",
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

async function readWorkspaceResource({ name, read, data, errors }) {
  try {
    const result = await read()
    data[name] = sanitizeResult(result)
    if (result?.ok !== true) {
      errors.push({
        operation: name,
        code: result?.errors?.[0]?.code ?? "BITUNIX_FUTURES_READ_FAILED",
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

async function readWorkspaceData({ broker, selectedSymbol, markets }) {
  const reads = [
    ["markets", async () => markets],
    ["symbolFilters", () => broker.getSymbolFilters({ symbol: selectedSymbol })],
    ["prices", () => broker.getPrices({ symbol: selectedSymbol })],
    ...REQUIRED_RECONCILIATION_READS.map(([name, read]) => [
      name,
      () => read(broker),
    ]),
    ["tradingSettings", () => broker.getFuturesTradingSettings({ symbols: [selectedSymbol] })],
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
  return {
    data,
    errors,
  }
}

async function resolveWorkspaceMarket({ broker, state, symbol }) {
  try {
    const markets = await loadMarketCatalog({
      broker,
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
        code: error?.code ?? "BITUNIX_FUTURES_MARKET_SELECTION_INVALID",
        message: safeMessage(error?.message),
      },
    }
  }
}

function createWorkspaceReader({
  broker,
  state,
  getStatus,
  allowLiveOrderMutations,
}) {
  async function getWorkspace({ symbol } = {}) {
    if (!state.connected) {
      return disconnectedWorkspace(state)
    }
    const selection = await resolveWorkspaceMarket({
      broker,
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
      broker,
      selectedSymbol: selection.selectedSymbol,
      markets: selection.markets,
    })
    if (errors.length > 0) {
      state.orderMutationState = "RECONCILIATION_REQUIRED"
    }
    return {
      ok: true,
      data: {
        provider: "bitunix",
        marketType: "futures",
        symbol: selection.selectedSymbol,
        environment: "live",
        connected: state.connected,
        userDataReady: broker.isUserDataReady === true,
        userDataStatus: state.userDataStatus,
        observationCount: state.observationCount,
        allowLiveOrderMutations,
        orderMutationState: state.orderMutationState,
        data,
        errors,
        observedAt: new Date().toISOString(),
        status: getStatus(),
      },
    }
  }
  return getWorkspace
}

function hasValidOrderIdentity({ input, state }) {
  return typeof input?.symbol === "string"
    && input.symbol === state.selectedSymbol
    && state.availableSymbols.includes(input.symbol)
    && input?.tradeSide === "OPEN"
    && input?.reduceOnly !== true
}

function hasValidOrderDetails(input) {
  return ["BUY", "SELL"].includes(input?.side)
    && ["MARKET", "LIMIT"].includes(input?.orderType)
    && typeof input?.qty === "string"
    && /^\d+(?:\.\d+)?$/.test(input.qty)
    && typeof input?.clientId === "string"
    && /^[-A-Za-z0-9_]{1,32}$/.test(input.clientId)
}

function hasValidOrderFields({ input, state }) {
  return hasValidOrderIdentity({
    input,
    state,
  }) && hasValidOrderDetails(input)
}

function hasValidLimitOrder(input) {
  return input.orderType !== "LIMIT"
    || (
      typeof input.price === "string"
      && /^\d+(?:\.\d+)?$/.test(input.price)
      && ["GTC", "IOC", "FOK", "POST_ONLY"].includes(input.effect)
    )
}

function validateOrder({ input, state }) {
  if (!hasValidOrderFields({
    input,
    state,
  })) {
    return {
      code: "BITUNIX_FUTURES_ORDER_INPUT_INVALID",
      message: "Only the currently selected, exchange-tradable Futures market supports OPEN orders with valid side, type, exact quantity and client ID.",
    }
  }
  if (!hasValidLimitOrder(input)) {
    return {
      code: "BITUNIX_FUTURES_LIMIT_ORDER_INPUT_INVALID",
      message: "LIMIT orders require an exact decimal price and supported time-in-force.",
    }
  }
  return null
}

function normalizeOrder(input) {
  return {
    symbol: input.symbol,
    side: input.side,
    orderType: input.orderType,
    tradeSide: "OPEN",
    qty: input.qty,
    clientId: input.clientId,
    reduceOnly: false,
    ...(input.orderType === "LIMIT"
      ? {
        price: input.price,
        effect: input.effect,
      }
      : {}),
  }
}

function notSent(error) {
  return {
    ok: false,
    mutationOutcome: "NOT_SENT",
    orderOutcome: "NOT_SENT",
    errors: [error],
  }
}

function createOrderSubmitter({
    broker,
    state,
    allowLiveOrderMutations,
  }) {
  return async function placeOrder(input) {
    const validationError = validateOrder({
      input,
      state,
    })
    if (validationError) {
      return notSent(validationError)
    }
    if (!allowLiveOrderMutations) {
      return notSent({
        code: "BITUNIX_FUTURES_LIVE_ORDER_MUTATIONS_DISABLED",
        message: "Live order mutations are disabled by the Harvester process configuration.",
      })
    }
    if (!state.connected || broker.isUserDataReady !== true) {
      return notSent({
        code: "BITUNIX_FUTURES_USER_DATA_NOT_READY",
        message: "The private user-data session is not active and reconciled.",
      })
    }
    if (state.orderMutationState !== "READY") {
      const submitting = state.orderMutationState === "SUBMITTING"
      return notSent({
        code: submitting
          ? "BITUNIX_FUTURES_ORDER_SUBMISSION_IN_PROGRESS"
          : "BITUNIX_FUTURES_ORDER_RECONCILIATION_REQUIRED",
        message: submitting
          ? "An order submission is already in progress."
          : "A previous order attempt must be reconciled before another order can be submitted.",
      })
    }
    state.orderMutationState = "SUBMITTING"
    state.unresolvedOrderClientId = input.clientId
    state.unresolvedOrderSymbol = input.symbol
    try {
      const result = await broker.createFuturesOrder(normalizeOrder(input))
      const definitelyNotAccepted = result?.mutationOutcome === "REJECTED"
        || (result?.mutationOutcome === "NOT_SENT" && result?.orderOutcome === "NOT_SENT")
      if (definitelyNotAccepted) {
        state.unresolvedOrderClientId = undefined
        state.unresolvedOrderSymbol = undefined
        state.orderMutationState = "READY"
      } else {
        state.orderMutationState = "RECONCILIATION_REQUIRED"
      }
      return result
    } catch (error) {
      state.orderMutationState = "RECONCILIATION_REQUIRED"
      throw error
    }
  }
}

function createLifecycle({ broker, state, ensurePrivateSession, reconcile }) {
  async function start() {
    if (state.startupPromise) {
      return state.startupPromise
    }
    state.startupPromise = (async () => {
      try {
        await broker.connect()
        state.connected = true
        await loadMarketCatalog({
          broker,
          state,
        })
        if (state.availableSymbols.length === 0) {
          throw new TypeError("Bitunix Futures has no currently OPEN and API-tradable markets")
        }
        state.selectedSymbol = defaultMarketSymbol({
          symbols: state.availableSymbols,
        })
        await ensurePrivateSession()
        const reconciliation = await reconcile({ symbol: state.selectedSymbol })
        if (reconciliation?.ok !== true) {
          state.startupError = reconciliation?.error ?? new BitunixFuturesTradingConsoleOperationError({
            operation: "private user-data reconciliation",
          })
          state.orderMutationState = "RECONCILIATION_REQUIRED"
          return false
        }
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
        await broker.disconnect()
      }
      state.connected = false
    }
  }
  return {
    start,
    close,
  }
}

export function createBitunixFuturesTradingConsole({
  broker,
  allowLiveOrderMutations = false,
} = {}) {
  if (!broker || typeof broker.connect !== "function") {
    throw new TypeError("A Bitunix Futures broker port is required")
  }
  const state = createState()
  const ensurePrivateSession = createPrivateSession({
    broker,
    state,
  })
  const reconciliation = createReconciliation({
    broker,
    state,
    ensurePrivateSession,
  })
  const getStatus = createStatusReader({
    broker,
    state,
    allowLiveOrderMutations,
  })
  const getWorkspace = createWorkspaceReader({
    broker,
    state,
    getStatus,
    allowLiveOrderMutations,
  })
  const placeOrder = createOrderSubmitter({
    broker,
    state,
    allowLiveOrderMutations,
  })
  const lifecycle = createLifecycle({
    broker,
    state,
    ensurePrivateSession,
    reconcile: reconciliation.reconcilePrivateSession,
  })
  return Object.freeze({
    available: true,
    start: lifecycle.start,
    getStatus,
    getWorkspace,
    reconcile: reconciliation.reconcilePrivateSession,
    placeOrder,
    close: lifecycle.close,
  })
}
