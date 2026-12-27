import {
  Asset,
  CanonicalOrder,
  Commission,
  Fill,
  Market,
  Money,
  Quantity,
} from "@coinzilla/entities"
import { assertDecimalString, compareDecimal, toResult } from "@coinzilla/utils"
import { Portfolio } from "../../domain/portfolio/portfolio.js"
import { OrderRegistry } from "../../domain/orders/order-registry.js"
import { createPausedMarketState, restoreOrderState } from "./restore-order-state.js"

function requireMarket({ marketMetadata, symbol }) {
  let entry
  if (marketMetadata instanceof Map) {
    entry = marketMetadata.get(symbol)
  } else if (Array.isArray(marketMetadata)) {
    entry = marketMetadata.find((item) => item?.market?.symbol === symbol || item?.symbol === symbol)
  }
  const market = entry instanceof Market ? entry : entry?.market
  if (!(market instanceof Market) || market.symbol !== symbol) {
    throw new Error(`Canonical exchange Market metadata is unavailable for recovered symbol ${symbol}`)
  }
  return market
}

function configuredMarketSymbols({ marketMetadata }) {
  let entries = []
  if (marketMetadata instanceof Map) {
    entries = [...marketMetadata.values()]
  } else if (Array.isArray(marketMetadata)) {
    entries = marketMetadata
  }
  return [...new Set(entries.map((entry) => {
    const market = entry instanceof Market ? entry : entry?.market
    return market instanceof Market ? market.symbol : entry?.symbol
  }).filter((symbol) => typeof symbol === "string" && symbol.trim()))]
}

function restoreCommissionAsset({ item, market }) {
  if (item.assetId === market.baseAsset.id) {
    if (item.asset !== market.baseAsset.code) {
      throw new Error(`Recovered commission asset code contradicts the market base asset identity for ${market.symbol}`)
    }
    return market.baseAsset
  }
  if (item.assetId === market.quoteAsset.id) {
    if (item.asset !== market.quoteAsset.code) {
      throw new Error(`Recovered commission asset code contradicts the market quote asset identity for ${market.symbol}`)
    }
    return market.quoteAsset
  }
  if (item.asset === market.baseAsset.code || item.asset === market.quoteAsset.code) {
    throw new Error(`Recovered commission asset ID contradicts a market asset code for ${market.symbol}`)
  }
  return new Asset({
    id: item.assetId,
    code: item.asset,
  })
}

function restoreCommissionQuoteValue({ item, market, isThirdAsset }) {
  if (item.quoteValue === undefined) {
    if (isThirdAsset && compareDecimal({
      left: item.amount,
      right: "0",
    }) > 0) {
      throw new Error(`Recovered third-asset commission is missing its historical quote valuation for ${market.symbol}`)
    }
    return undefined
  }
  if (item.quoteValue.assetId !== market.quoteAsset.id ||
      item.quoteValue.asset !== market.quoteAsset.code) {
    throw new Error(`Recovered commission quote valuation does not match the market quote asset for ${market.symbol}`)
  }
  if (isThirdAsset &&
      compareDecimal({
        left: item.amount,
        right: "0",
      }) > 0 &&
      compareDecimal({
        left: item.quoteValue.amount,
        right: "0",
      }) <= 0) {
    throw new Error(`Recovered third-asset commission quote valuation must be greater than zero for ${market.symbol}`)
  }
  return new Money({
    amount: item.quoteValue.amount,
    asset: market.quoteAsset,
  })
}

function restoreCommission({ item, market }) {
  const isThirdAsset = item.assetId !== market.baseAsset.id &&
    item.assetId !== market.quoteAsset.id
  const asset = restoreCommissionAsset({
    item,
    market,
  })
  const quoteValue = restoreCommissionQuoteValue({
    item,
    market,
    isThirdAsset,
  })
  return new Commission({
    amount: new Money({
      amount: item.amount,
      asset,
    }),
    ...(quoteValue === undefined ? {} : { quoteValue }),
  })
}

function restoreFill({ data, market }) {
  const commissions = data.commissions.map((item) => restoreCommission({
    item,
    market,
  }))
  const fill = new Fill({
    tradeId: data.tradeId,
    brokerOrderId: data.brokerOrderId,
    clientOrderId: data.clientOrderId,
    market,
    side: data.side,
    price: new Money({
      amount: data.price,
      asset: market.quoteAsset,
    }),
    quantity: new Quantity({
      amount: data.quantity,
      asset: market.baseAsset,
    }),
    quoteQuantity: new Money({
      amount: data.quoteQuantity,
      asset: market.quoteAsset,
    }),
    liquidityRole: data.liquidityRole,
    executedAt: data.executedAt,
    commissions,
    commissionStatus: data.commissionStatus,
  })
  if (fill.id !== data.fillId) {
    throw new Error(`Recovered fill ID does not match canonical market and trade identity: ${data.fillId}`)
  }
  return fill
}

function getRestoredOrderStatus({ order }) {
  if (order.submissionOutcome === "REJECTED") {
    return "REJECTED"
  }
  if (order.cancellationState === "CANCELED") {
    return "CANCELED"
  }
  if (order.exchangeStatusHint === "REJECTED") {
    return "REJECTED"
  }
  return "UNKNOWN"
}

function restoreOrder({
      order,
      market,
    }) {
  const status = getRestoredOrderStatus({ order })
  if (status === "REJECTED" && order.cumulativeFillQuantity !== "0") {
    throw new Error(`Rejected recovered order contains executed quantity: ${order.clientOrderId}`)
  }
  if (status === "CANCELED" && !order.brokerOrderId) {
    throw new Error(`Confirmed canceled recovered order has no brokerOrderId: ${order.clientOrderId}`)
  }
  let limitPrice
  if (order.type !== "MARKET") {
    limitPrice = new Money({ amount: order.price, 
      asset: market.quoteAsset })
  }
  return new CanonicalOrder({
    clientOrderId: order.clientOrderId,
    brokerOrderId: order.brokerOrderId,
    market,
    side: order.side,
    type: order.type,
    limitPrice,
    originalQuantity: new Quantity({ amount: order.quantity, 
      asset: market.baseAsset }),
    executedQuantity: new Quantity({ amount: order.cumulativeFillQuantity, 
      asset: market.baseAsset }),
    status,
  })
}

function validateStickySafetyBlockers({ stickySafetyBlockers }) {
  if (!Array.isArray(stickySafetyBlockers)) {
    throw new TypeError("Recovery projection stickySafetyBlockers must be an array")
  }
  for (const blocker of stickySafetyBlockers) {
    const scope = blocker?.scope ?? "MARKET"
    if (!blocker || typeof blocker.reason !== "string" || !blocker.reason.trim() ||
        (scope === "ACCOUNT" && blocker.symbol !== null) ||
        (scope === "MARKET" && (typeof blocker.symbol !== "string" || !blocker.symbol.trim())) ||
        !["ACCOUNT", "MARKET"].includes(scope)) {
      throw new TypeError("Recovery projection contains an invalid sticky safety blocker")
    }
  }
}

function validateRecoveryCycleEvaluationIdentity({ evaluation }) {
  if (!evaluation || typeof evaluation.symbol !== "string" || !evaluation.symbol.trim()) {
    throw new TypeError("Recovery projection contains an invalid recovery-cycle symbol")
  }
  if (typeof evaluation.marketId !== "string" || !evaluation.marketId.trim()) {
    throw new TypeError("Recovery projection contains an invalid recovery-cycle market identity")
  }
  if (typeof evaluation.sellOrderClientId !== "string" || !evaluation.sellOrderClientId.trim()) {
    throw new TypeError("Recovery projection contains an invalid recovery-cycle client order identity")
  }
  if (typeof evaluation.sellOrderBrokerOrderId !== "string" || !evaluation.sellOrderBrokerOrderId.trim()) {
    throw new TypeError("Recovery projection contains an invalid recovery-cycle broker order identity")
  }
  if (typeof evaluation.reason !== "string" || !evaluation.reason.trim()) {
    throw new TypeError("Recovery projection contains an invalid recovery-cycle reason")
  }
  if (!["CONTINUE_SELL_THROUGH", "BLOCKED"].includes(evaluation.outcome)) {
    throw new TypeError("Recovery projection contains an unsupported recovery-cycle outcome")
  }
  if (!Number.isSafeInteger(evaluation.sequence) || evaluation.sequence < 0) {
    throw new TypeError("Recovery projection contains an invalid recovery-cycle sequence")
  }
}

function validateRecoveryCycleEvaluationAmounts({ evaluation }) {
  for (const field of ["realizedNetProfit", "activeQuantity", "keepQuantity", "minProfit"]) {
    assertDecimalString({
      value: evaluation[field],
      field: `recoveryCycleEvaluation.${field}`,
    })
  }
}

function validateRecoveryCycleEvaluationMarket({ evaluation, marketMetadata }) {
  const market = requireMarket({
    marketMetadata,
    symbol: evaluation.symbol,
  })
  if (market.id !== evaluation.marketId) {
    throw new Error(`Recovery-cycle evaluation market identity conflicts with canonical exchange metadata for ${evaluation.symbol}`)
  }
}

function validateRecoveryCycleEvaluations({ recoveryCycleEvaluations, marketMetadata }) {
  if (!Array.isArray(recoveryCycleEvaluations)) {
    throw new TypeError("Recovery projection recoveryCycleEvaluations must be an array")
  }
  for (const evaluation of recoveryCycleEvaluations) {
    validateRecoveryCycleEvaluationIdentity({ evaluation })
    validateRecoveryCycleEvaluationAmounts({ evaluation })
    validateRecoveryCycleEvaluationMarket({
      evaluation,
      marketMetadata,
    })
  }
}

function validateProjectionData({ projection, marketMetadata, strategyReplayAdapters }) {
  if (projection?.ok !== true || !projection.data) {
    throw new TypeError("restoreHarvesterJournalState requires a successful recovery projection")
  }
  const { data } = projection
  for (const field of ["orders", "fills", "recoveryCycles", "pausedMarkets"]) {
    if (!Array.isArray(data[field])) {
      throw new TypeError(`Recovery projection ${field} must be an array`)
    }
  }
  strategyReplayAdapters.assertReplaySupported({ data })
  const stickySafetyBlockers = data.stickySafetyBlockers ?? []
  validateStickySafetyBlockers({ stickySafetyBlockers })
  const recoveryCycleEvaluations = data.recoveryCycleEvaluations ?? []
  validateRecoveryCycleEvaluations({
    recoveryCycleEvaluations,
    marketMetadata,
  })
  return {
    data,
    stickySafetyBlockers,
    recoveryCycleEvaluations,
  }
}

function createPortfolioEvents({ data }) {
  const portfolioEvents = [
    ...data.fills.map((fill) => ({ type: "fill", 
      sequence: fill.sequence, 
      value: fill })),
    ...data.recoveryCycles.map((cycle) => ({ type: "cycle", 
      sequence: cycle.sequence, 
      value: cycle })),
  ]
  if (portfolioEvents.some((event) => !Number.isSafeInteger(event.sequence) || event.sequence < 0)) {
    throw new TypeError("Recovery projection must retain a valid Journal sequence for every fill and cycle")
  }
  portfolioEvents.sort((...events) => {
    const [left, right] = events
    return left.sequence - right.sequence
  })
  return portfolioEvents
}

function replayFillEvent({
        item,
        sequence,
        market,
        state,
        strategyReplayAdapters,
        sessions,
        orders,
      }) {
  const fill = restoreFill({
    data: item,
    market,
  })
  strategyReplayAdapters.replayFill({
    item,
    fill,
    sequence,
    market,
    state,
    sessions,
    orders,
  })
}
function replayRecoveryCycleEvent({
      item,
      sequence,
      market,
      state,
      strategyReplayAdapters,
    }) {
  strategyReplayAdapters.replayRecoveryCycle({
    item,
    sequence,
    market,
    state,
  })
}
function replayPortfolioEvents({ events, marketMetadata, strategyReplayAdapters, sessions, orders }) {
  const state = {
    portfolio: new Portfolio(),
    recoveryLedgers: new Map(),
    completedOrderClientIds: new Set(),
    trailingBuySequenceBySymbol: new Map(),
    completedCycleSequenceBySymbol: new Map(),
  }
  for (const event of events) {
    const { value: item, sequence, type } = event
    const market = requireMarket({
      marketMetadata,
      symbol: item.symbol,
    })
    if (type === "fill") {
      replayFillEvent({
        item,
        sequence,
        market,
        state,
        strategyReplayAdapters,
        sessions,
        orders,
      })
      continue
    }
    replayRecoveryCycleEvent({
      item,
      sequence,
      market,
      state,
      strategyReplayAdapters,
    })
  }
  return state
}


function assertStrategyReplayAdapters(strategyReplayAdapters) {
  if (!strategyReplayAdapters ||
      typeof strategyReplayAdapters.assertReplaySupported !== "function" ||
      typeof strategyReplayAdapters.replayFill !== "function" ||
      typeof strategyReplayAdapters.replayRecoveryCycle !== "function" ||
      typeof strategyReplayAdapters.createOrderOwnership !== "function" ||
      typeof strategyReplayAdapters.createTrailingBuySymbols !== "function" ||
      typeof strategyReplayAdapters.restoreOrderCancellation !== "function" ||
      typeof strategyReplayAdapters.createRestoredState !== "function") {
    throw new TypeError("Journal restoration requires complete strategy-owned replay adapters")
  }
}

function createRestoredOrderRegistry({ orderState }) {
  return new OrderRegistry({
    orders: orderState.restoredOrders,
    ownerships: orderState.restoredOwnerships,
  })
}

function createRestoredJournalStateResult({
  data,
  strategyReplayAdapters,
  stickySafetyBlockers,
  recoveryCycleEvaluations,
  replayState,
  orderState,
  orderRegistry,
  pausedMarkets,
  durablePausedMarkets,
  trailingBuySymbols,
}) {
  return Object.freeze({
    ...strategyReplayAdapters.createRestoredState({ replayState }),
    portfolio: replayState.portfolio,
    recoveryLedgers: replayState.recoveryLedgers,
    orderRegistry,
    journalFills: Object.freeze([...data.fills]),
    stickySafetyBlockers: Object.freeze([...stickySafetyBlockers]),
    recoveryCycleEvaluations: Object.freeze([...recoveryCycleEvaluations]),
    accountSnapshots: Object.freeze([...(data.accountSnapshots ?? [])]),
    openOrderSnapshots: Object.freeze([...(data.openOrderSnapshots ?? [])]),
    sessions: Object.freeze([...(data.sessions ?? [])]),
    marketHistoryCoverage: Object.freeze([...(data.marketHistoryCoverage ?? [])]),
    pausedMarkets,
    durablePausedMarkets,
    recoveryManagedPausedMarkets: orderState.recoveryManagedPausedMarkets,
    recoveryManagedCancellationClientOrderIds: orderState.recoveryManagedCancellationClientOrderIds,
    unrequestedTerminalOrderClientIds: orderState.unrequestedTerminalOrderClientIds,
    replacementIntents: orderState.replacementIntents,
    trailingBuyRepriceIntents: orderState.trailingBuyRepriceIntents,
    completedOrderClientIds: replayState.completedOrderClientIds,
    trailingBuySymbols,
    requiresExchangeReconciliation: data.requiresExchangeReconciliation === true,
  })
}

function createRestoredJournalState({
  projection,
  marketMetadata,
  strategyReplayAdapters,
}) {
  const validated = validateProjectionData({
    projection,
    marketMetadata,
    strategyReplayAdapters,
  })
  const { data, stickySafetyBlockers, recoveryCycleEvaluations } = validated
  const replayState = replayPortfolioEvents({
    events: createPortfolioEvents({ data }),
    marketMetadata,
    strategyReplayAdapters,
    sessions: data.sessions,
    orders: data.orders,
  })
  const { durablePausedMarkets, pausedMarkets } = createPausedMarketState({
    data,
    stickySafetyBlockers,
    recoveryCycleEvaluations,
    marketMetadata,
    configuredMarketSymbols,
  })
  const orderState = restoreOrderState({
    data,
    marketMetadata,
    durablePausedMarkets,
    pausedMarkets,
    strategyReplayAdapters,
    requireMarket,
    restoreOrder,
  })
  const trailingBuySymbols = strategyReplayAdapters.createTrailingBuySymbols({
    completedCycleSequenceBySymbol: replayState.completedCycleSequenceBySymbol,
    trailingBuySequenceBySymbol: replayState.trailingBuySequenceBySymbol,
  })
  const orderRegistry = createRestoredOrderRegistry({ orderState })
  return createRestoredJournalStateResult({
    data,
    strategyReplayAdapters,
    stickySafetyBlockers,
    recoveryCycleEvaluations,
    replayState,
    orderState,
    orderRegistry,
    pausedMarkets,
    durablePausedMarkets,
    trailingBuySymbols,
  })
}

/**
 * Rehydrate immutable domain values from a validated recovery projection.
 * This function is offline and performs no broker calls or exchange mutations.
 * Every non-rejected order is restored as UNKNOWN/CANCELED and still requires
 * canonical read-only exchange reconciliation before trading can resume.
 */
export function restoreHarvesterJournalState({
  projection,
  marketMetadata,
  strategyReplayAdapters,
} = {}) {
  try {
    assertStrategyReplayAdapters(strategyReplayAdapters)
    return toResult({
      data: createRestoredJournalState({
        projection,
        marketMetadata,
        strategyReplayAdapters,
      }),
    })
  } catch (error) {
    return toResult({ error })
  }
}
