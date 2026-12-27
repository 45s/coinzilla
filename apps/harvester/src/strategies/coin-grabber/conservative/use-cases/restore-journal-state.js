import { assertDecimalString, compareDecimal, subtractDecimal } from "@coinzilla/utils"
import { StrategyId, normalizeStrategyId } from "../../../../shared/domain/strategy-ids.js"
import { RecoveryLedger } from "../domain/recovery-ledger.js"
import { updateTradingAccounting } from "./update-trading-accounting.js"

function getConservativeJournalReplayState({ state }) {
  state.strategyReplayState ??= new Map()
  let strategyState = state.strategyReplayState.get(StrategyId.COIN_GRABBER)
  if (!strategyState) {
    strategyState = {
      recoveryLedgers: state.recoveryLedgers ?? new Map(),
      trailingBuySequenceBySymbol: state.trailingBuySequenceBySymbol ?? new Map(),
      completedCycleSequenceBySymbol: state.completedCycleSequenceBySymbol ?? new Map(),
      completedOrderClientIds: state.completedOrderClientIds ?? new Set(),
    }
    state.strategyReplayState.set(StrategyId.COIN_GRABBER, strategyState)
  }
  return strategyState
}

export function replayConservativeFill({ item, fill, sequence, market, state }) {
  const strategyState = getConservativeJournalReplayState({ state })
  const recoveryLedger = strategyState.recoveryLedgers.get(market.id) ?? RecoveryLedger.empty({
    market,
  })
  const result = updateTradingAccounting({
    portfolio: state.portfolio,
    recoveryLedger,
    fill,
  })
  if (!result.ok) {
    throw result.errors?.[0] ?? new Error(`Unable to replay recovered fill ${fill.id}`)
  }
  state.portfolio = result.data.portfolio
  strategyState.recoveryLedgers.set(market.id, result.data.recoveryLedger)
  if (fill.side === "BUY") {
    strategyState.trailingBuySequenceBySymbol.set(item.symbol, sequence)
  }
}

function validateConservativeRecoveryCycleReplay({ item, market, state, strategyState }) {
  if (item.marketId !== market.id) {
    throw new Error(
      `Recovery-cycle market identity conflicts with canonical exchange metadata for ${item.symbol}`,
    )
  }
  const recoveryLedger = strategyState.recoveryLedgers.get(market.id)
  const position = state.portfolio.getPosition({
    marketId: market.id,
    strategyId: StrategyId.COIN_GRABBER,
  })
  if (!recoveryLedger || !position) {
    throw new Error(
      `Recovery-cycle completion has no replayed Position and RecoveryLedger for ${item.symbol}`,
    )
  }
  const realizedNetProfit = subtractDecimal({
    left: recoveryLedger.netSellProceeds,
    right: position.spent.amount,
  })
  if (
    compareDecimal({
      left: realizedNetProfit,
      right: item.realizedNetProfit,
    }) !== 0
  ) {
    throw new Error(
      `Recovery-cycle realized profit conflicts with replayed fills for ${item.symbol}`,
    )
  }
  if (
    compareDecimal({
      left: position.baseQuantity.amount,
      right: item.freeQuantity,
    }) !== 0
  ) {
    throw new Error(
      `Recovery-cycle completion must allocate all replayed active inventory (keepQuantity plus validated dust) for ${item.symbol}`,
    )
  }
  return {
    recoveryLedger,
    position,
  }
}

function applyConservativeRecoveryCycleReplay({
  item,
  sequence,
  market,
  state,
  strategyState,
  recoveryLedger,
  position,
}) {
  let nextPortfolio = state.portfolio
  if (
    compareDecimal({
      left: item.freeQuantity,
      right: "0",
    }) > 0
  ) {
    nextPortfolio = nextPortfolio.allocateFreeQuantity({
      marketId: market.id,
      strategyId: StrategyId.COIN_GRABBER,
      quantity: item.freeQuantity,
    })
  }
  nextPortfolio = nextPortfolio.resetRecoveryBasis({
    marketId: market.id,
    strategyId: StrategyId.COIN_GRABBER,
  })
  const resetLedger = recoveryLedger.resetCycle({
    minProfit: item.minProfit,
    spent: position.spent,
  })
  state.portfolio = nextPortfolio
  strategyState.recoveryLedgers.set(market.id, resetLedger)
  strategyState.completedOrderClientIds.add(item.completedOrderClientId)
  strategyState.completedCycleSequenceBySymbol.set(item.symbol, sequence)
}

export function replayConservativeRecoveryCycle({ item, sequence, market, state }) {
  const strategyState = getConservativeJournalReplayState({ state })
  const replay = validateConservativeRecoveryCycleReplay({
    item,
    market,
    state,
    strategyState,
  })
  applyConservativeRecoveryCycleReplay({
    item,
    sequence,
    market,
    state,
    strategyState,
    ...replay,
  })
}

export function createConservativeTrailingBuySymbols({
  completedCycleSequenceBySymbol,
  trailingBuySequenceBySymbol,
}) {
  const trailingBuySymbols = new Set()
  for (const [symbol, cycleSequence] of completedCycleSequenceBySymbol) {
    if ((trailingBuySequenceBySymbol.get(symbol) ?? -1) < cycleSequence) {
      trailingBuySymbols.add(symbol)
    }
  }
  return trailingBuySymbols
}


function pauseDurableMarket({ symbol, durablePausedMarkets, pausedMarkets }) {
  durablePausedMarkets.add(symbol)
  pausedMarkets.add(symbol)
}

function pauseRecoveryManagedMarket({ symbol, state, pausedMarkets }) {
  state.recoveryManagedPausedMarkets.add(symbol)
  pausedMarkets.add(symbol)
}

function markPendingRecoveryCancellation({ order, state, durablePausedMarkets, pausedMarkets }) {
  if (order.cancellationReason === "BUY_FILLED_RECALCULATE_RECOVERY_SELL" && order.side === "SELL") {
    state.replacementIntents.add(order.symbol)
    state.recoveryManagedCancellationClientOrderIds.add(order.clientOrderId)
    pauseRecoveryManagedMarket({ symbol: order.symbol,
state,
pausedMarkets })
    return
  }
  if (order.cancellationReason === "TRAILING_BUY_REPRICE" && order.side === "BUY") {
    state.trailingBuyRepriceIntents.add(order.symbol)
    state.recoveryManagedCancellationClientOrderIds.add(order.clientOrderId)
    pauseRecoveryManagedMarket({ symbol: order.symbol,
state,
pausedMarkets })
    return
  }
  pauseDurableMarket({ symbol: order.symbol,
durablePausedMarkets,
pausedMarkets })
}

function getReplacementSide({ order }) {
  if (order.cancellationReason === "TRAILING_BUY_REPRICE") {return "BUY"}
  if (order.cancellationReason === "BUY_FILLED_RECALCULATE_RECOVERY_SELL") {return "SELL"}
  return undefined
}

function markConfirmedRecoveryCancellation({
  order, state, latestSubmissionSequenceBySymbolSide, durablePausedMarkets, pausedMarkets,
}) {
  const replacementSide = getReplacementSide({ order })
  if (!replacementSide) {
    pauseDurableMarket({ symbol: order.symbol,
durablePausedMarkets,
pausedMarkets })
    return
  }
  const latestReplacementSequence = latestSubmissionSequenceBySymbolSide.get(
    `${order.symbol}:${replacementSide}`,
  ) ?? -1
  if (order.cancellationSequence <= latestReplacementSequence) {return}
  if (replacementSide === "BUY") {
    state.trailingBuyRepriceIntents.add(order.symbol)
    state.recoveryManagedCancellationClientOrderIds.add(order.clientOrderId)
  } else {
    state.replacementIntents.add(order.symbol)
  }
  pauseRecoveryManagedMarket({ symbol: order.symbol,
state,
pausedMarkets })
}

export function restoreConservativeOrderCancellationState({
  order, state, latestSubmissionSequenceBySymbolSide, durablePausedMarkets, pausedMarkets,
}) {
  if (order.cancellationState === "NONE") {
    state.unrequestedTerminalOrderClientIds.add(order.clientOrderId)
  }
  if (order.cancellationState === "CANCELED" &&
      compareDecimal({ left: order.cumulativeFillQuantity,
right: "0" }) > 0) {
    pauseDurableMarket({ symbol: order.symbol,
durablePausedMarkets,
pausedMarkets })
  }
  if (["REQUESTED", "UNKNOWN"].includes(order.cancellationState)) {
    markPendingRecoveryCancellation({ order,
state,
durablePausedMarkets,
pausedMarkets })
    return
  }
  if (order.cancellationState === "CANCELED" &&
      compareDecimal({ left: order.cumulativeFillQuantity,
right: "0" }) === 0) {
    markConfirmedRecoveryCancellation({
      order,
state,
latestSubmissionSequenceBySymbolSide,
durablePausedMarkets,
pausedMarkets,
    })
  }
}


function resolveExplicitConservativeStrategyId({ explicitStrategyId }) {
  try {
    return normalizeStrategyId({ strategyId: explicitStrategyId }) === StrategyId.COIN_GRABBER
      ? StrategyId.COIN_GRABBER
      : undefined
  } catch {
    return undefined
  }
}

function isConservativeJournalPurpose({ item, matchingOrder, strategyMode }) {
  const purpose = item?.purpose ?? matchingOrder?.purpose
  return (
    purpose === "CONSERVATIVE_BUY" ||
    purpose === "CONSERVATIVE_SELL" ||
    strategyMode === "conservative"
  )
}

export function resolveConservativeJournalStrategyId({
  item,
  matchingOrder,
  strategyMode,
} = {}) {
  const explicitStrategyId =
    item?.strategyId ??
    matchingOrder?.strategyId ??
    matchingOrder?.ownership?.strategyId
  if (typeof explicitStrategyId === "string" && explicitStrategyId.trim()) {
    return resolveExplicitConservativeStrategyId({ explicitStrategyId })
  }
  return isConservativeJournalPurpose({ item,
matchingOrder,
strategyMode })
    ? StrategyId.COIN_GRABBER
    : undefined
}


export function createConservativeOrderRestorationState() {
  return {
    replacementIntents: new Set(),
    trailingBuyRepriceIntents: new Set(),
    unrequestedTerminalOrderClientIds: new Set(),
    recoveryManagedPausedMarkets: new Set(),
    recoveryManagedCancellationClientOrderIds: new Set(),
  }
}

export function createConservativeOrderRestorationResult({ state }) {
  return {
    replacementIntents: state.replacementIntents,
    trailingBuyRepriceIntents: state.trailingBuyRepriceIntents,
    unrequestedTerminalOrderClientIds: state.unrequestedTerminalOrderClientIds,
    recoveryManagedPausedMarkets: state.recoveryManagedPausedMarkets,
    recoveryManagedCancellationClientOrderIds: state.recoveryManagedCancellationClientOrderIds,
  }
}


export function createConservativeRestoredState({ replayState }) {
  const strategyState = replayState.strategyReplayState.get(StrategyId.COIN_GRABBER)
  const emptyState = {
    recoveryLedgers: new Map(),
    trailingBuySequenceBySymbol: new Map(),
    completedCycleSequenceBySymbol: new Map(),
    completedOrderClientIds: new Set(),
  }
  const restoredState = strategyState ?? emptyState
  return {
    recoveryLedgers: restoredState.recoveryLedgers,
    completedOrderClientIds: restoredState.completedOrderClientIds,
    trailingBuySymbols: createConservativeTrailingBuySymbols({
      completedCycleSequenceBySymbol: restoredState.completedCycleSequenceBySymbol,
      trailingBuySequenceBySymbol: restoredState.trailingBuySequenceBySymbol,
    }),
  }
}

function validateConservativeRecoveryCycleEvaluationIdentity({ evaluation }) {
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

function validateConservativeRecoveryCycleEvaluationAmounts({ evaluation }) {
  for (const field of ["realizedNetProfit", "activeQuantity", "keepQuantity", "minProfit"]) {
    assertDecimalString({
      value: evaluation[field],
      field: `recoveryCycleEvaluation.${field}`,
    })
  }
}

function validateConservativeRecoveryCycleEvaluationMarket({ evaluation, marketMetadata, requireMarket }) {
  const market = requireMarket({ marketMetadata,
symbol: evaluation.symbol })
  if (market.id !== evaluation.marketId) {
    throw new Error(`Recovery-cycle evaluation market identity conflicts with canonical exchange metadata for ${evaluation.symbol}`)
  }
}

export function validateConservativeRecoveryCycleEvaluations({
  recoveryCycleEvaluations, marketMetadata, requireMarket,
}) {
  if (!Array.isArray(recoveryCycleEvaluations)) {
    throw new TypeError("Recovery projection recoveryCycleEvaluations must be an array")
  }
  for (const evaluation of recoveryCycleEvaluations) {
    validateConservativeRecoveryCycleEvaluationIdentity({ evaluation })
    validateConservativeRecoveryCycleEvaluationAmounts({ evaluation })
    validateConservativeRecoveryCycleEvaluationMarket({ evaluation,
marketMetadata,
requireMarket })
  }
}

export function getConservativeStrategyPausedMarkets({ recoveryCycleEvaluations } = {}) {
  return new Set(
    recoveryCycleEvaluations
      .filter(({ outcome }) => outcome === "BLOCKED")
      .map(({ symbol }) => symbol),
  )
}
