import { toResult } from "@coinzilla/utils"
import { VOLATILITY_PROTECTION_MODES } from "../../../../domain/market/volatility-protection-state.js"

function createMarketDataBlockers({
  metadata,
  marketPrice,
  priceFresh,
  marketBook,
  bookRequired,
  bookFresh,
}) {
  const blockers = []
  if (!metadata?.market) {
    blockers.push("MARKET_METADATA_UNAVAILABLE")
  }
  if (!marketPrice) {
    blockers.push("MARKET_PRICE_UNAVAILABLE")
  } else if (!priceFresh) {
    blockers.push("MARKET_PRICE_STALE")
  }
  if (bookRequired && !marketBook) {
    blockers.push("MARKET_BOOK_UNAVAILABLE")
  } else if (bookRequired && !bookFresh) {
    blockers.push("MARKET_BOOK_STALE")
  }
  return blockers
}

function createOperatorPauseBlockers({
  safetyPaused,
  operatorPaused,
  operatorBuyPaused,
  recoveryManagedPaused,
  replacementPending,
  trailingBuyRepricePending,
}) {
  const blockers = []
  if (safetyPaused) {
    blockers.push("STRATEGY_SAFETY_PAUSED")
  }
  if (operatorPaused) {
    blockers.push("OPERATOR_PAUSED")
  }
  if (operatorBuyPaused) {
    blockers.push("OPERATOR_BUYS_PAUSED")
  }
  if (recoveryManagedPaused) {
    blockers.push("RECOVERY_MANAGED_PAUSED")
  }
  if (replacementPending) {
    blockers.push("ORDER_REPLACEMENT_PENDING")
  }
  if (trailingBuyRepricePending) {
    blockers.push("TRAILING_BUY_REPRICE_PENDING")
  }
  return blockers
}

function createOperatorProtectionBlockers({
  volatilityState,
  openOrderBlockerActive,
}) {
  const blockers = []
  if (volatilityState && volatilityState.mode !== VOLATILITY_PROTECTION_MODES.NORMAL) {
    blockers.push("VOLATILITY_PROTECTION_ACTIVE")
  }
  if (openOrderBlockerActive) {
    blockers.push("OPEN_ORDER_OWNERSHIP_BLOCKER")
  }
  return blockers
}

function createOperatorMarketBlockers(options) {
  if (options.pairConfig.enabled !== true) {
    return ["MARKET_DISABLED"]
  }
  return [
    ...createMarketDataBlockers(options),
    ...createOperatorPauseBlockers(options),
    ...createOperatorProtectionBlockers(options),
  ]
}

function createOperatorVolatilityProtectionSnapshot({ volatilityState }) {
  if (!volatilityState) {
    return null
  }
  return Object.freeze({
    mode: volatilityState.mode,
    reason: volatilityState.reason,
    stableCandleCount: volatilityState.stableCandleCount,
    volatilityRatio: volatilityState.volatilityRatio,
    natr: volatilityState.natr,
    referenceNatr: volatilityState.referenceNatr,
    atr: volatilityState.atr,
  })
}

function createOperatorMarketSnapshotBlockerFacts({
  state,
  symbol,
  pairConfig,
  metadata,
  marketPrice,
  priceFresh,
  marketBook,
  bookRequired,
  bookFresh,
  safetyPaused,
  operatorPaused,
  operatorBuyPaused,
  recoveryManagedPaused,
  replacementPending,
  trailingBuyRepricePending,
  volatilityState,
  openOrderBlockerActive,
}) {
  const safetyPauseCancellation = state.strategySafetyPauseStatuses.get(symbol) ?? null
  const blockers = createOperatorMarketBlockers({
    pairConfig,
    metadata,
    marketPrice,
    priceFresh,
    marketBook,
    bookRequired,
    bookFresh,
    safetyPaused,
    operatorPaused,
    operatorBuyPaused,
    recoveryManagedPaused,
    replacementPending,
    trailingBuyRepricePending,
    volatilityState,
    openOrderBlockerActive,
  })
  if (safetyPauseCancellation?.status === "INCOMPLETE") {
    blockers.push("STRATEGY_PAUSE_CANCELLATION_INCOMPLETE")
  }
  return {
    safetyPauseCancellation,
    blockers,
  }
}

function createOperatorMarketDataFacts({
  state,
  symbol,
  pairConfig,
  getCurrentMarketMetadata,
  isMarketPriceFresh,
  isMarketBookFresh,
}) {
  const metadata = getCurrentMarketMetadata({ symbol })
  const marketPrice = state.prices.get(symbol)
  const priceFresh = marketPrice ? isMarketPriceFresh(marketPrice) : false
  const marketBook = state.books.get(symbol)
  const bookFresh = marketBook ? isMarketBookFresh(marketBook) : false
  const orderType = metadata?.orderType ?? pairConfig.orderType ?? "LIMIT_MAKER"
  return {
    metadata,
    marketPrice,
    priceFresh,
    marketBook,
    bookRequired: orderType === "LIMIT_MAKER",
    bookFresh,
  }
}

export function isOperatorBuyPauseActive({ state, symbol } = {}) {
  return state.operatorAllBuysPaused === true ||
    state.operatorBuyPausedMarkets?.has(symbol) === true
}

function createOperatorMarketControlFacts({ state, symbol }) {
  return {
    operatorPaused: state.operatorPausedMarkets.has(symbol),
    operatorBuyPaused: isOperatorBuyPauseActive({
      state,
      symbol,
    }),
    safetyPaused: state.durablePausedMarkets.has(symbol) ||
      (state.paused.has(symbol) && !state.recoveryManagedPausedMarkets.has(symbol)),
    recoveryManagedPaused: state.recoveryManagedPausedMarkets.has(symbol),
    replacementPending: state.replacementIntents.has(symbol),
    trailingBuyRepricePending: state.trailingBuyRepriceIntents.has(symbol),
  }
}

function createOperatorMarketProtectionFacts({
  state,
  symbol,
  pairConfig,
  hasBlockingOpenOrdersForSymbol,
  isVolatilityProtectionEnabledForSymbol,
}) {
  const openOrderBlockerActive = pairConfig.enabled === true &&
    hasBlockingOpenOrdersForSymbol({ symbol })
  const volatilityEnabled = isVolatilityProtectionEnabledForSymbol(symbol)
  const volatilityState = volatilityEnabled
    ? state.volatilityProtection.get(symbol)
    : undefined
  return {
    openOrderBlockerActive,
    volatilityState,
  }
}

function createOperatorMarketSnapshotFacts(options) {
  const { state, symbol, pairConfig } = options
  const dataFacts = createOperatorMarketDataFacts(options)
  const controlFacts = createOperatorMarketControlFacts({
    state,
    symbol,
  })
  const protectionFacts = createOperatorMarketProtectionFacts(options)
  const facts = {
    ...dataFacts,
    ...controlFacts,
    ...protectionFacts,
  }
  const { safetyPauseCancellation, blockers } = createOperatorMarketSnapshotBlockerFacts({
    state,
    symbol,
    pairConfig,
    ...facts,
  })
  return {
    ...facts,
    safetyPauseCancellation,
    volatilityProtection: createOperatorVolatilityProtectionSnapshot({
      volatilityState: facts.volatilityState,
    }),
    blockers,
  }
}

function createOperatorMarketSnapshotIdentity({ symbol, pairConfig }) {
  return {
    symbol,
    enabled: pairConfig.enabled === true,
  }
}

function createOperatorMarketSnapshotMetadata({ facts, pairConfig }) {
  const market = facts.metadata?.market
  return {
    baseAsset: market?.baseAsset?.code ?? null,
    quoteAsset: market?.quoteAsset?.code ?? null,
    marketMetadataReady: Boolean(market),
    orderType: facts.metadata?.orderType ?? pairConfig.orderType ?? "LIMIT_MAKER",
  }
}

function createOperatorMarketSnapshotPrice({ facts }) {
  return {
    latestPrice: facts.marketPrice?.price ?? null,
    priceTimestamp: facts.marketPrice?.timestamp ?? null,
    priceFresh: facts.priceFresh,
  }
}

function createOperatorMarketSnapshotBook({ facts }) {
  return {
    bookRequired: facts.bookRequired,
    bookTimestamp: facts.marketBook?.timestamp ?? null,
    bookFresh: facts.bookFresh,
  }
}

function createOperatorMarketSnapshotControls({ facts }) {
  return {
    operatorPaused: facts.operatorPaused,
    operatorBuysPaused: facts.operatorBuyPaused,
    safetyPaused: facts.safetyPaused,
    safetyPauseCancellation: facts.safetyPauseCancellation,
    recoveryManagedPaused: facts.recoveryManagedPaused,
    replacementPending: facts.replacementPending,
    trailingBuyRepricePending: facts.trailingBuyRepricePending,
    openOrderBlockerActive: facts.openOrderBlockerActive,
    volatilityProtection: facts.volatilityProtection,
  }
}

function createOperatorMarketSnapshot(options) {
  const { symbol, pairConfig } = options
  const facts = createOperatorMarketSnapshotFacts(options)
  return Object.freeze({
    ...createOperatorMarketSnapshotIdentity({
      symbol,
      pairConfig,
    }),
    ...createOperatorMarketSnapshotMetadata({
      facts,
      pairConfig,
    }),
    ...createOperatorMarketSnapshotPrice({ facts }),
    ...createOperatorMarketSnapshotBook({ facts }),
    ...createOperatorMarketSnapshotControls({ facts }),
    blockers: Object.freeze(facts.blockers),
  })
}

export function createConservativeOperatorMarketSnapshotsGetter({
  state,
  pairs,
  runTransition,
  getCurrentMarketMetadata,
  isMarketPriceFresh,
  isMarketBookFresh,
  hasBlockingOpenOrdersForSymbol,
  isVolatilityProtectionEnabledForSymbol,
} = {}) {
  return () => runTransition({
    task: async () => {
      const markets = Object.entries(pairs).map(([symbol, pairConfig]) =>
        createOperatorMarketSnapshot({
          state,
          symbol,
          pairConfig,
          getCurrentMarketMetadata,
          isMarketPriceFresh,
          isMarketBookFresh,
          hasBlockingOpenOrdersForSymbol,
          isVolatilityProtectionEnabledForSymbol,
        })
      )
      return toResult({
        data: Object.freeze({
          markets: Object.freeze(markets),
        }),
      })
    },
  })
}
