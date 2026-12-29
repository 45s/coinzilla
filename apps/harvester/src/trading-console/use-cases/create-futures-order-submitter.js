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

export function createOrderSubmitter({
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