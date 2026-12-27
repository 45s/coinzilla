import { StrategyId, normalizeStrategyId } from "../domain/strategy-ids.js"
import { rejectAggressiveJournalReplay, resolveAggressiveJournalStrategyId } from "../../strategies/coin-grabber/aggressive/index.js"

function findOrderForJournalFill({ item, orders }) {
  return (Array.isArray(orders) ? orders : []).find(
    (order) =>
      (typeof item?.fillId === "string" &&
        Array.isArray(order?.fillIds) &&
        order.fillIds.includes(item.fillId)) ||
      (typeof item?.clientOrderId === "string" &&
        order?.clientOrderId === item.clientOrderId) ||
      (typeof item?.brokerOrderId === "string" &&
        order?.brokerOrderId === item.brokerOrderId),
  )
}

function resolveLegacyJournalStrategyMode({ item, sessions }) {
  const matchingSession = (Array.isArray(sessions) ? sessions : []).find(
    (session) =>
      typeof item?.sessionId === "string" &&
      session?.sessionId === item.sessionId,
  )
  if (typeof matchingSession?.strategyMode === "string") {
    return matchingSession.strategyMode
  }
  const strategyModes = new Set(
    (Array.isArray(sessions) ? sessions : [])
      .map((session) => session?.strategyMode)
      .filter((mode) => typeof mode === "string" && mode.trim()),
  )
  return strategyModes.size === 1 ? [...strategyModes][0] : undefined
}


function resolveLegacyJournalStrategyId({ item, sessions, orders } = {}) {
  const matchingOrder = findOrderForJournalFill({ item, orders })
  const explicitStrategyId = item?.strategyId ?? matchingOrder?.strategyId ?? matchingOrder?.ownership?.strategyId
  const purposeItem = item ? { ...item, strategyId: undefined } : item
  const purposeOrder = matchingOrder ? {
    ...matchingOrder,
    strategyId: undefined,
    ownership: matchingOrder.ownership
      ? { ...matchingOrder.ownership, strategyId: undefined }
      : matchingOrder.ownership,
  } : matchingOrder
  const purposeContext = { item: purposeItem, matchingOrder: purposeOrder }
  const purposeCandidates = [
    resolveAggressiveJournalStrategyId(purposeContext),
    resolveConservativeJournalStrategyId(purposeContext),
    resolveLegacyPositionReducerJournalStrategyId(purposeContext),
  ].filter(Boolean)
  const context = { item, matchingOrder }
  if (typeof explicitStrategyId === "string" && explicitStrategyId.trim()) {
    const normalizedExplicitStrategyId = normalizeStrategyId({ strategyId: explicitStrategyId })
    if (purposeCandidates.length > 0 && !purposeCandidates.includes(normalizedExplicitStrategyId)) {
      throw new Error("Legacy Journal explicit strategy identity conflicts with order purpose evidence")
    }
    return normalizedExplicitStrategyId
  }
  const strategyMode = resolveLegacyJournalStrategyMode({ item, sessions })
  if (purposeCandidates.length === 1) return purposeCandidates[0]
  if (purposeCandidates.length > 1) {
    throw new Error("Legacy Journal purpose evidence resolves to multiple strategy owners")
  }
  const modeCandidates = [
    resolveAggressiveJournalStrategyId({ ...context, strategyMode }),
    resolveConservativeJournalStrategyId({ ...context, strategyMode }),
    resolveLegacyPositionReducerJournalStrategyId({ ...context, strategyMode }),
  ].filter(Boolean)
  if (modeCandidates.length === 1) return modeCandidates[0]
  if (modeCandidates.length > 1) {
    throw new Error("Legacy Journal mode evidence resolves to multiple strategy owners")
  }
  if (strategyMode) {
    throw new Error(`Legacy Journal replay cannot infer a strategy identity from mode ${strategyMode}`)
  }
  throw new Error("Legacy Journal replay requires an explicit strategy identity when process strategy modes are mixed or unknown")
}

import {
  replayConservativeFill,
  replayConservativeRecoveryCycle,
  resolveConservativeJournalStrategyId,
  restoreConservativeOrderCancellationState,
  createConservativeOrderRestorationState,
  createConservativeOrderRestorationResult,
  createConservativeRestoredState,
  validateConservativeRecoveryCycleEvaluations,
  getConservativeStrategyPausedMarkets,
  handleRecoveryCompletedEvent,
  handleRecoveryNotCompletedEvent,
  recordConservativeFullyFilledSell,
  assertConservativeRecoveryProjectionComplete,
  createConservativeRecoveryProjection,
} from "../../strategies/coin-grabber/conservative/index.js"
import {
  assertLegacyPositionReducerJournalReplayDeferred,
  replayLegacyPositionReducerFill,
  createLegacyPositionReducerOrderOwnership,
  resolveLegacyPositionReducerJournalStrategyId,
  prepareLegacyPositionReducerJournalReplayItem,
  isLegacyPositionReducerOrder,
  createLegacyPositionReducerRestoredState,
} from "../../strategies/legacy-position-reducer/index.js"

function replayJournalFill({
  item,
  fill,
  sequence,
  market,
  state,
  sessions,
  orders,
} = {}) {
  const matchingOrder = findOrderForJournalFill({
    item,
    orders,
  })
  const strategyId = resolveLegacyJournalStrategyId({
    item,
    sessions,
    orders,
  })
  if (strategyId === StrategyId.LEGACY_POSITION_REDUCER) {
    return replayLegacyPositionReducerFill({
      item: prepareLegacyPositionReducerJournalReplayItem({
        item,
        matchingOrder,
        strategyId,
      }),
      fill,
      market,
      sequence,
      state,
    })
  }
  if (strategyId === StrategyId.COIN_GRABBER) {
    return replayConservativeFill({
      item,
      fill,
      market,
      sequence,
      state,
    })
  }
  if (strategyId === StrategyId.COIN_GRABBER_AGGRESSIVE) {
    rejectAggressiveJournalReplay()
  }
  throw new Error(`No strategy journal replay adapter for ${strategyId}`)
}

export function createHarvesterJournalReplayAdapters() {
  return Object.freeze({
    assertReplaySupported: assertLegacyPositionReducerJournalReplayDeferred,
    replayFill: replayJournalFill,
    createOrderOwnership: createLegacyPositionReducerOrderOwnership,
    isStrategyManagedSellOrder: ({ order } = {}) => isLegacyPositionReducerOrder({ order }),
    createOrderRestorationState: createConservativeOrderRestorationState,
    createOrderRestorationResult: createConservativeOrderRestorationResult,
    createRestoredState: ({ replayState, orderState, projectionData }) => ({
      ...createLegacyPositionReducerRestoredState({ replayState }),
      ...createConservativeRestoredState({ replayState }),
      ...createConservativeOrderRestorationResult({ state: orderState }),
      recoveryCycleEvaluations: Object.freeze([...(projectionData?.recoveryCycleEvaluations ?? [])]),
    }),
    restoreOrderCancellation: restoreConservativeOrderCancellationState,
    validateStrategyProjection: ({ data, marketMetadata, requireMarket }) => {
      if (!Array.isArray(data.recoveryCycles ?? [])) {
        throw new TypeError("Conservative recovery projection cycles must be an array")
      }
      const recoveryCycleEvaluations = data.recoveryCycleEvaluations ?? []
      validateConservativeRecoveryCycleEvaluations({ recoveryCycleEvaluations, marketMetadata, requireMarket })
      return { pausedMarkets: getConservativeStrategyPausedMarkets({ recoveryCycleEvaluations }) }
    },
    onFillApplied: recordConservativeFullyFilledSell,
    handleRecoveryCompletedEvent,
    handleRecoveryNotCompletedEvent,
    assertRecoveryProjectionComplete: assertConservativeRecoveryProjectionComplete,
    createRecoveryProjection: createConservativeRecoveryProjection,
    createReplayEvents: ({ data }) => (data.recoveryCycles ?? []).map((cycle) => ({
      type: "strategy",
      sequence: cycle.sequence,
      value: cycle,
    })),
    replayStrategyEvent: ({ item, sequence, market, state }) => replayConservativeRecoveryCycle({
      item,
      sequence,
      market,
      state,
    }),
  })
}
