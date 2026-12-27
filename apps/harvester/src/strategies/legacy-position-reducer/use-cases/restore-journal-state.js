import { addDecimal, compareDecimal } from "@coinzilla/utils"
import { StrategyId, normalizeStrategyId } from "../../../shared/domain/strategy-ids.js"
import { createOrderOwnership } from "../../../domain/orders/order-ownership.js"

function isLegacyPositionReducerStrategyId(strategyId) {
  try {
    return normalizeStrategyId({ strategyId }) === StrategyId.LEGACY_POSITION_REDUCER
  } catch {
    return false
  }
}

function isLegacyPositionReducerActivity(item) {
  if (isLegacyPositionReducerStrategyId(item.strategyId)) {
    return true
  }
  if (item.strategyId === StrategyId.COIN_GRABBER) {
    return false
  }
  return ["RECOVERY_BUY", "RECOVERY_SELL"].includes(item.purpose)
}

function hasCompleteLegacyPositionReducerBuyFillEvidence({ order, fills }) {
  if (
    order.submissionOutcome !== "ACKNOWLEDGED" ||
    order.exchangeStatusHint !== "FILLED" ||
    order.cancellationState !== "NONE" ||
    !Array.isArray(order.fillIds) ||
    order.fillIds.length === 0 ||
    compareDecimal({
      left: order.cumulativeFillQuantity,
      right: order.quantity,
    }) !== 0
  ) {
    return false
  }
  const fillIds = new Set(order.fillIds)
  const ownedFills = fills.filter((fill) => fillIds.has(fill.fillId))
  if (ownedFills.length !== order.fillIds.length) {
    return false
  }
  return ownedFills.every((fill) => (
    isLegacyPositionReducerStrategyId(fill.strategyId) &&
    fill.purpose === "RECOVERY_BUY" &&
    fill.side === "BUY" &&
    fill.clientOrderId === order.clientOrderId &&
    fill.brokerOrderId === order.brokerOrderId &&
    fill.symbol === order.symbol &&
    fill.positionId === order.positionId &&
    fill.cycleId === order.cycleId
  ))
}

function isReplayableLegacyPositionReducerBuyOrder({ item, fills }) {
  const hasOwnedBuyIdentity = (
    isLegacyPositionReducerStrategyId(item.strategyId) &&
    item.purpose === "RECOVERY_BUY" &&
    item.side === "BUY" &&
    typeof item.positionId === "string" &&
    item.positionId.trim().length > 0 &&
    typeof item.cycleId === "string" &&
    item.cycleId.trim().length > 0
  )
  return hasOwnedBuyIdentity && hasCompleteLegacyPositionReducerBuyFillEvidence({
    order: item,
    fills,
  })
}

export function assertLegacyPositionReducerJournalReplayDeferred({ data }) {
  const replayableBuyOrders = data.orders.filter((item) => isReplayableLegacyPositionReducerBuyOrder({
    item,
    fills: data.fills,
  }))
  const replayableBuyOrderIds = new Set(replayableBuyOrders.map(({ clientOrderId }) => clientOrderId))
  const replayableBuyFillIds = new Set(replayableBuyOrders.flatMap(({ fillIds }) => fillIds))
  const hasUnsupportedLegacyPositionReducerOrders = data.orders.some((item) => (
    isLegacyPositionReducerActivity(item) && !replayableBuyOrderIds.has(item.clientOrderId)
  ))
  const hasUnsupportedLegacyPositionReducerFills = data.fills.some((item) => (
    isLegacyPositionReducerActivity(item) && !replayableBuyFillIds.has(item.fillId)
  ))
  const lifecycle = data.legacyPositionReducerLifecycle
  const hasCandidateOrders = lifecycle?.ordersByCycle?.some(({ orders }) =>
    orders.some((order) => !replayableBuyOrderIds.has(order.clientOrderId))
  ) ?? false
  const hasCandidateFills = lifecycle?.appliedFillsByCycle?.some(({ fills }) =>
    fills.some((fill) => !replayableBuyFillIds.has(fill.fillId))
  ) ?? false
  if (
    hasUnsupportedLegacyPositionReducerOrders ||
    hasUnsupportedLegacyPositionReducerFills ||
    hasCandidateOrders ||
    hasCandidateFills
  ) {
    throw new Error(
      "Legacy Position Reducer Journal replay is deferred; refusing to restore SELL, unresolved BUY, or ambiguous LPR activity without canonical/mixed-sell allocation evidence.",
    )
  }
}

function getLegacyPositionReducerBuyExecutionByCycle({ state }) {
  state.strategyReplayState ??= new Map()
  let strategyState = state.strategyReplayState.get(StrategyId.LEGACY_POSITION_REDUCER)
  if (!strategyState) {
    strategyState = { buyExecutionByCycle: state.legacyPositionReducerBuyExecutionByCycle ?? new Map() }
    state.strategyReplayState.set(StrategyId.LEGACY_POSITION_REDUCER, strategyState)
  }
  return strategyState.buyExecutionByCycle
}

function recordLegacyPositionReducerBuyExecution({ item, fill, state }) {
  const buyExecutionByCycle = getLegacyPositionReducerBuyExecutionByCycle({ state })
  if (typeof item.cycleId !== "string" || !item.cycleId.trim()) {
    throw new Error(`Recovered Legacy Position Reducer BUY fill has no cycle ownership: ${fill.id}`)
  }
  const current = buyExecutionByCycle.get(item.cycleId) ?? {
    fillIds: new Set(),
    quantity: "0",
    quoteQuantity: "0",
  }
  if (current.fillIds.has(fill.id)) {
    return
  }
  const fillIds = new Set(current.fillIds)
  fillIds.add(fill.id)
  buyExecutionByCycle.set(item.cycleId, Object.freeze({
    fillIds,
    quantity: addDecimal({
      left: current.quantity,
      right: fill.quantity.amount,
    }),
    quoteQuantity: addDecimal({
      left: current.quoteQuantity,
      right: fill.quoteQuantity.amount,
    }),
  }))
}

export function replayLegacyPositionReducerFill({ item, fill, state }) {
  if (fill.side === "SELL") {
    throw new Error(
      "Legacy Position Reducer SELL fill cannot be restored without persisted mixed-sell allocation evidence",
    )
  }
  const result = state.portfolio.applyFill({
    fill,
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    positionId: item.positionId,
  })
  state.portfolio = result.portfolio
  if (result.applied) {
    recordLegacyPositionReducerBuyExecution({
      item,
      fill,
      state,
    })
  }
}

export function createLegacyPositionReducerOrderOwnership({ order }) {
  if (!isLegacyPositionReducerStrategyId(order?.strategyId)) {
    return undefined
  }
  return createOrderOwnership({
    ownership: {
      strategyId: StrategyId.LEGACY_POSITION_REDUCER,
      positionId: order.positionId,
      purpose: order.purpose,
      cycleId: order.cycleId,
    },
    clientOrderId: order.clientOrderId,
    ...(order.brokerOrderId === undefined ? {} : { brokerOrderId: order.brokerOrderId }),
  })
}


function resolveExplicitLegacyPositionReducerStrategyId({ explicitStrategyId }) {
  try {
    return normalizeStrategyId({ strategyId: explicitStrategyId }) === StrategyId.LEGACY_POSITION_REDUCER
      ? StrategyId.LEGACY_POSITION_REDUCER
      : undefined
  } catch {
    return undefined
  }
}

function hasLegacyPositionReducerRecoveryPurpose({ purpose, cycleId }) {
  if (purpose === "RECOVERY_BUY") {
    return true
  }
  return (
    purpose === "RECOVERY_SELL" &&
    typeof cycleId === "string" &&
    cycleId.trim().length > 0
  )
}

function isLegacyPositionReducerJournalMode({ strategyMode }) {
  return (
    strategyMode === "legacy-position-reducer" ||
    strategyMode === "recovery-seller"
  )
}

function getExplicitLegacyPositionReducerStrategyId({ item, matchingOrder }) {
  return (
    item?.strategyId ??
    matchingOrder?.strategyId ??
    matchingOrder?.ownership?.strategyId
  )
}

function getLegacyPositionReducerPurposeEvidence({ item, matchingOrder }) {
  return {
    purpose: item?.purpose ?? matchingOrder?.purpose,
    cycleId:
      item?.cycleId ??
      matchingOrder?.cycleId ??
      matchingOrder?.ownership?.cycleId,
  }
}

function hasExplicitStrategyIdentity(strategyId) {
  return typeof strategyId === "string" && strategyId.trim().length > 0
}

export function resolveLegacyPositionReducerJournalStrategyId({
  item,
  matchingOrder,
  strategyMode,
} = {}) {
  const explicitStrategyId = getExplicitLegacyPositionReducerStrategyId({
    item,
    matchingOrder,
  })
  if (hasExplicitStrategyIdentity(explicitStrategyId)) {
    return resolveExplicitLegacyPositionReducerStrategyId({
      explicitStrategyId,
    })
  }
  const purposeEvidence = getLegacyPositionReducerPurposeEvidence({
    item,
    matchingOrder,
  })
  const hasRecoveryPurpose =
    hasLegacyPositionReducerRecoveryPurpose(purposeEvidence)
  const hasLegacyMode = isLegacyPositionReducerJournalMode({ strategyMode })
  return hasRecoveryPurpose || hasLegacyMode
    ? StrategyId.LEGACY_POSITION_REDUCER
    : undefined
}


export function prepareLegacyPositionReducerJournalReplayItem({ item, matchingOrder, strategyId } = {}) {
  return {
    ...item,
    strategyId,
    purpose: item.purpose ?? matchingOrder?.purpose,
    positionId: item.positionId ?? matchingOrder?.positionId ?? matchingOrder?.ownership?.positionId,
    cycleId: item.cycleId ?? matchingOrder?.cycleId ?? matchingOrder?.ownership?.cycleId,
  }
}


export function createLegacyPositionReducerRestoredState({ replayState }) {
  const strategyState = replayState.strategyReplayState.get(StrategyId.LEGACY_POSITION_REDUCER)
  return {
    legacyPositionReducerBuyExecutionByCycle: strategyState?.buyExecutionByCycle ?? new Map(),
  }
}
