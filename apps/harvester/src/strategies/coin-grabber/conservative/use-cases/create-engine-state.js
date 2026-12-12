import { OrderRegistry } from "../../../../domain/orders/order-registry.js"
import { createVolatilityProtectionState } from "../../../../domain/market/volatility-protection-state.js"
import { linkSharedAccountOrderRegistry } from "../../../../application/providers/account-runtime-registry.js"

function validateInitialEngineState({ initialState, pairs } = {}) {
  const initialRegistry = initialState.orderRegistry ?? OrderRegistry.empty()
  if (!(initialRegistry instanceof OrderRegistry)) {
    throw new TypeError("initialState.orderRegistry must be an OrderRegistry")
  }
  const stringCollectionFields = [
    "pausedMarkets",
    "operatorPausedMarkets",
    "durablePausedMarkets",
    "recoveryManagedPausedMarkets",
    "recoveryManagedCancellationClientOrderIds",
    "unrequestedTerminalOrderClientIds",
    "replacementIntents",
    "trailingBuyRepriceIntents",
    "completedOrderClientIds",
    "reconciledTerminalOrderClientIds",
    "trailingBuySymbols",
  ]
  for (const field of stringCollectionFields) {
    const values = initialState[field]
    const validCollection = Array.isArray(values) || values instanceof Set
    const validValues = values === undefined ||
      (validCollection && [...values].every((value) =>
        typeof value === "string" && value.trim().length > 0))
    if (!validValues) {
      throw new TypeError(`initialState.${field} must contain non-empty strings`)
    }
  }
  for (const symbol of initialState.operatorPausedMarkets ?? []) {
    if (!Object.hasOwn(pairs, symbol)) {
      throw new TypeError(`initialState.operatorPausedMarkets contains an unconfigured market: ${symbol}`)
    }
  }
  if (
    initialState.journalFills !== undefined &&
    !Array.isArray(initialState.journalFills)
  ) {
    throw new TypeError("initialState.journalFills must be an array")
  }
  return initialRegistry
}

function createInitialJournalFillIndex({ journalFills } = {}) {
  const journalFillsById = new Map()
  for (const journalFill of journalFills ?? []) {
    const validFillId = typeof journalFill?.fillId === "string" &&
      journalFill.fillId.trim().length > 0
    if (!validFillId || journalFillsById.has(journalFill.fillId)) {
      throw new TypeError("initialState.journalFills must contain unique canonical fill IDs")
    }
    journalFillsById.set(journalFill.fillId, journalFill)
  }
  return journalFillsById
}

function getInitialStateArray({ initialState, key }) {
  return initialState[key] ?? []
}

function createInitialVolatilityProtection({ markets }) {
  const enabledMarkets = Object.entries(markets).filter(([, marketConfig]) =>
    marketConfig?.enabled === true &&
    marketConfig?.enableVolatilityProtection !== false
  )
  return new Map(enabledMarkets.map(([symbol]) => [
    symbol,
    createVolatilityProtectionState({ symbol }),
  ]))
}

function createInitialEngineStateCore({ initialRegistry, journalFillsById }) {
  return {
    registry: initialRegistry,
    journalFillsById,
    prices: new Map(),
    books: new Map(),
    lastBuyPrices: new Map(),
    buyExecutionTotals: new Map(),
    sellExecutionTotals: new Map(),
    processedFillIdsByOrder: new Map(),
    processedFillsByOrder: new Map(),
    lastAdjustmentPrices: new Map(),
    buyReferenceOverrides: new Map(),
    deferredEvaluations: new Set(),
    operatorAllBuysPaused: false,
    operatorBuyPausedMarkets: new Set(),
    completedRecoverySellSymbols: new Set(),
    completedRecoverySellOrdersBySymbol: new Map(),
    shutdownRecoveryReplanSymbols: new Set(),
    marketPriceEventIds: new Map(),
    volatilityCancellationAttemptBySymbol: new Map(),
    volatilitySnapshotSignatureBySymbol: new Map(),
  }
}

function createInitialEngineTrackingState({ initialState }) {
  return {
    strategySafetyPauseStatuses: new Map(),
    strategySafetyPauseCancellationInProgress: new Set(),
    ownedBuyCancellationInProgress: new Set(),
    trailingBuy: new Map([...getInitialStateArray({
      initialState,
      key: "trailingBuySymbols",
    })].map((symbol) => [symbol, true])),
    paused: new Set(getInitialStateArray({
      initialState,
      key: "pausedMarkets",
    })),
    operatorPausedMarkets: new Set(getInitialStateArray({
      initialState,
      key: "operatorPausedMarkets",
    })),
    durablePausedMarkets: new Set(getInitialStateArray({
      initialState,
      key: "durablePausedMarkets",
    })),
    recoveryManagedPausedMarkets: new Set(getInitialStateArray({
      initialState,
      key: "recoveryManagedPausedMarkets",
    })),
    recoveryManagedCancellationClientOrderIds: new Set(getInitialStateArray({
      initialState,
      key: "recoveryManagedCancellationClientOrderIds",
    })),
    unrequestedTerminalOrderClientIds: new Set(getInitialStateArray({
      initialState,
      key: "unrequestedTerminalOrderClientIds",
    })),
    replacementIntents: new Set(getInitialStateArray({
      initialState,
      key: "replacementIntents",
    })),
    trailingBuyRepriceIntents: new Set(getInitialStateArray({
      initialState,
      key: "trailingBuyRepriceIntents",
    })),
    completedOrderTransitions: new Set(getInitialStateArray({
      initialState,
      key: "completedOrderClientIds",
    })),
    reconciledTerminalOrderClientIds: new Set(getInitialStateArray({
      initialState,
      key: "reconciledTerminalOrderClientIds",
    })),
  }
}

function createInitialEngineState({
  initialState = {},
  pairs,
  volatilityPairs = pairs,
  initialRegistry,
} = {}) {
  const journalFillsById = createInitialJournalFillIndex({
    journalFills: initialState.journalFills,
  })
  const state = {
    ...createInitialEngineStateCore({
      initialRegistry,
      journalFillsById,
    }),
    ...createInitialEngineTrackingState({
      initialState,
    }),
    volatilityProtection: createInitialVolatilityProtection({
      markets: volatilityPairs,
    }),
  }
  linkSharedAccountOrderRegistry({
    state,
    initialState,
  })
  return {
    journalFillsById,
    state,
  }
}

function bindSharedAccountOrderRegistry({ state, sharedAccountState } = {}) {
  if (sharedAccountState === undefined) {
    return
  }
  const validSharedAccountState = sharedAccountState &&
    typeof sharedAccountState === "object" &&
    sharedAccountState.orderRegistry instanceof OrderRegistry
  if (!validSharedAccountState) {
    throw new TypeError("sharedAccountState must expose an OrderRegistry")
  }
  if (state.registry !== sharedAccountState.orderRegistry) {
    throw new TypeError("initialState.orderRegistry must match sharedAccountState.orderRegistry")
  }
  Object.defineProperty(state, "registry", {
    enumerable: true,
    get: () => sharedAccountState.orderRegistry,
    set: (registry) => {
      if (!(registry instanceof OrderRegistry)) {
        throw new TypeError("sharedAccountState.orderRegistry must remain an OrderRegistry")
      }
      sharedAccountState.orderRegistry = registry
    },
  })
}

export function createConservativeEngineState({
  initialState = {},
  pairs,
  volatilityPairs = pairs,
  sharedAccountState,
} = {}) {
  const initialRegistry = validateInitialEngineState({
    initialState,
    pairs,
  })
  const { state } = createInitialEngineState({
    initialState,
    pairs,
    volatilityPairs,
    initialRegistry,
  })
  bindSharedAccountOrderRegistry({
    state,
    sharedAccountState,
  })
  return state
}

export function createRecoveryManagedCancellationState({ state } = {}) {
  const hasPendingRecoveryManagedCancellation = ({ symbol, side } = {}) =>
    [...state.recoveryManagedCancellationClientOrderIds].some((clientOrderId) => {
      const order = state.registry.getOrder({ clientOrderId })
      return order?.market.symbol === symbol &&
        (side === undefined || order.side === side)
    })
  const releaseRecoveryManagedPause = ({ symbol } = {}) => {
    const hasBlockingPause = !state.recoveryManagedPausedMarkets.has(symbol) ||
      hasPendingRecoveryManagedCancellation({ symbol }) ||
      state.durablePausedMarkets.has(symbol) ||
      state.replacementIntents.has(symbol) ||
      state.trailingBuyRepriceIntents.has(symbol)
    if (hasBlockingPause) {
      return false
    }
    state.recoveryManagedPausedMarkets.delete(symbol)
    state.paused.delete(symbol)
    return true
  }
  const resolveRecoveryManagedCancellation = ({ order } = {}) => {
    if (!state.recoveryManagedCancellationClientOrderIds.delete(order.clientOrderId)) {
      return false
    }
    const { market: { symbol } } = order
    if (
      order.side === "SELL" &&
      !hasPendingRecoveryManagedCancellation({
        symbol,
        side: "SELL",
      })
    ) {
      state.replacementIntents.delete(symbol)
    }
    if (
      order.side === "BUY" &&
      !hasPendingRecoveryManagedCancellation({
        symbol,
        side: "BUY",
      })
    ) {
      state.trailingBuyRepriceIntents.delete(symbol)
    }
    releaseRecoveryManagedPause({ symbol })
    return true
  }
  return {
    hasPendingRecoveryManagedCancellation,
    releaseRecoveryManagedPause,
    resolveRecoveryManagedCancellation,
  }
}
