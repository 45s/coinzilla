import { BitunixFuturesBroker, BitunixFuturesConfig } from "@coinzilla/brokers"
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

const SYMBOL = "XAGUSDT"
const TERMINAL_ORDER_STATUSES = new Set(["FILLED", "CANCELED", "EXPIRED"])
const REQUIRED_RECONCILIATION_READS = Object.freeze([
  ["balances", (broker) => broker.getBalances({ marginCoin: "USDT" })],
  ["positions", (broker) => broker.getFuturesPositions({ symbol: SYMBOL })],
  ["orders", (broker) => broker.getFuturesPendingOrders({ symbol: SYMBOL })],
  ["tpSlOrders", (broker) => broker.getFuturesPendingTpSlOrders({ symbol: SYMBOL })],
])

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

function createState() {
  return {
    connected: false,
    unsubscribeUserData: undefined,
    userDataStatus: null,
    startupError: null,
    observationCount: 0,
    orderMutationState: "RECONCILIATION_REQUIRED",
    unresolvedOrderClientId: undefined,
    startupPromise: undefined,
  }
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

function createReconciliation({ broker, state, ensurePrivateSession }) {
  async function reconcile() {
    return reconcileBrokerResources({ broker })
  }
  async function reconcilePrivateSession() {
    if (state.orderMutationState === "SUBMITTING") {
      return {
        ok: false,
        error: {
          code: "BITUNIX_FUTURES_ORDER_SUBMISSION_IN_PROGRESS",
          message: "Wait for the in-flight order submission to finish before reconciling the private session.",
        },
      }
    }
    if (!state.connected) {
      return {
        ok: false,
        error: {
          code: "BITUNIX_FUTURES_NOT_CONNECTED",
          message: "Bitunix Futures broker is not connected.",
        },
      }
    }
    try {
      await ensurePrivateSession()
      await reconcile()
      let resolvedOrder
      if (state.unresolvedOrderClientId) {
        const clientOrderId = state.unresolvedOrderClientId
        const orderResult = await broker.getCanonicalOrder({
          symbol: SYMBOL,
          clientOrderId,
        })
        if (orderResult?.ok !== true) {
          const error = {
            code: "BITUNIX_FUTURES_ORDER_OUTCOME_UNRESOLVED",
            message: safeMessage(
              orderResult?.errors?.[0]?.message
                ?? "The previous order outcome could not be verified by client ID.",
            ),
          }
          state.startupError = error
          return { ok: false, error }
        }
        const orderStatus = orderResult.data?.status
        if (!TERMINAL_ORDER_STATUSES.has(orderStatus)) {
          const error = {
            code: "BITUNIX_FUTURES_ORDER_STILL_ACTIVE",
            message: `The previous order remains ${orderStatus ?? "UNKNOWN"}; keep the order gate closed until its exchange status is terminal.`,
          }
          state.startupError = error
          return { ok: false, error }
        }
        resolvedOrder = { clientOrderId, status: orderStatus }
        state.unresolvedOrderClientId = undefined
      }
      state.startupError = null
      state.orderMutationState = "READY"
      return {
        ok: true,
        data: {
          reconciled: true,
          userDataReady: broker.isUserDataReady === true,
          ...(resolvedOrder === undefined ? {} : { resolvedOrder }),
          observedAt: new Date().toISOString(),
        },
      }
    } catch (error) {
      state.startupError = error
      return {
        ok: false,
        error: {
          code: error?.code ?? "BITUNIX_FUTURES_RECONCILIATION_FAILED",
          message: safeMessage(error?.message ?? "Private account reconciliation failed."),
        },
      }
    }
  }
  return {
    reconcile,
    reconcilePrivateSession,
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

function createWorkspaceReader({
  broker,
  state,
  getStatus,
  allowLiveOrderMutations,
}) {
  async function getWorkspace() {
    const status = getStatus()
    if (!state.connected) {
      return disconnectedWorkspace(state)
    }
    const reads = [
      ["markets", () => broker.getExchangeMarkets()],
      ["symbolFilters", () => broker.getSymbolFilters({ symbol: SYMBOL })],
      ["prices", () => broker.getPrices({ symbol: SYMBOL })],
      ...REQUIRED_RECONCILIATION_READS.map(([name, read]) => [
        name,
        () => read(broker),
      ]),
      ["tradingSettings", () => broker.getFuturesTradingSettings({ symbols: [SYMBOL] })],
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
      ok: true,
      data: {
        provider: "bitunix",
        marketType: "futures",
        symbol: SYMBOL,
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
        status,
      },
    }
  }
  return getWorkspace
}

function hasValidOrderIdentity(input) {
  return input?.symbol === SYMBOL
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

function hasValidOrderFields(input) {
  return hasValidOrderIdentity(input) && hasValidOrderDetails(input)
}

function hasValidLimitOrder(input) {
  return input.orderType !== "LIMIT"
    || (
      typeof input.price === "string"
      && /^\d+(?:\.\d+)?$/.test(input.price)
      && ["GTC", "IOC", "FOK", "POST_ONLY"].includes(input.effect)
    )
}

function validateOrder(input) {
  if (!hasValidOrderFields(input)) {
    return {
      code: "BITUNIX_FUTURES_ORDER_INPUT_INVALID",
      message: "Only XAGUSDT OPEN orders with valid side, type, exact quantity and client ID are supported.",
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
    symbol: SYMBOL,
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
  }) {
  return async function placeOrder(input) {
    const validationError = validateOrder(input)
    if (validationError) {
      return notSent(validationError)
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
    try {
      const result = await broker.createFuturesOrder(normalizeOrder(input))
      const definitelyNotAccepted = result?.mutationOutcome === "REJECTED"
        || (result?.mutationOutcome === "NOT_SENT" && result?.orderOutcome === "NOT_SENT")
      if (definitelyNotAccepted) {
        state.unresolvedOrderClientId = undefined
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
        await ensurePrivateSession()
        await reconcile()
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
  env = process.env,
  logger,
  brokerFactory = ({ config }) => new BitunixFuturesBroker({
    config,
    logger,
  }),
} = {}) {
  let configuration
  try {
    configuration = resolveConfiguration({ env })
  } catch (error) {
    return createUnavailable(
      `Bitunix Futures trading console configuration is invalid: ${safeMessage(error?.message)}`,
    )
  }
  if (!configuration.config) {
    return createUnavailable(configuration.reason)
  }
  let broker
  try {
    broker = brokerFactory({ config: configuration.config })
  } catch (error) {
    return createUnavailable(
      `Bitunix Futures trading console could not be initialized: ${safeMessage(error?.message)}`,
    )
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
    allowLiveOrderMutations: configuration.allowLiveOrderMutations,
  })
  const getWorkspace = createWorkspaceReader({
    broker,
    state,
    getStatus,
    allowLiveOrderMutations: configuration.allowLiveOrderMutations,
  })
  const placeOrder = createOrderSubmitter({
    broker,
    state,
  })
  const lifecycle = createLifecycle({
    broker,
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
    close: lifecycle.close,
  })
}
