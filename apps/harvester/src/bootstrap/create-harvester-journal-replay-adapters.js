import { StrategyId, normalizeStrategyId } from "../shared/domain/strategy-ids.js"
import { rejectAggressiveJournalReplay, resolveAggressiveJournalStrategyId } from "../strategies/coin-grabber/aggressive/index.js"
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
} from "../strategies/coin-grabber/conservative/index.js"
import {
  assertLegacyPositionReducerJournalReplayDeferred,
  replayLegacyPositionReducerFill,
  createLegacyPositionReducerOrderOwnership,
  resolveLegacyPositionReducerJournalStrategyId,
  prepareLegacyPositionReducerJournalReplayItem,
  createLegacyPositionReducerRestoredState,
} from "../strategies/legacy-position-reducer/index.js"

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


function getExplicitJournalStrategyId({ item, matchingOrder }) {
  return item?.strategyId ?? matchingOrder?.strategyId ?? matchingOrder?.ownership?.strategyId
}

function createLegacyJournalPurposeContext({ item, matchingOrder }) {
  const purposeItem = item
    ? {
        ...item,
        strategyId: undefined,
      }
    : item
  const purposeOrder = matchingOrder
    ? {
        ...matchingOrder,
        strategyId: undefined,
        ownership: matchingOrder.ownership
          ? {
              ...matchingOrder.ownership,
              strategyId: undefined,
            }
          : matchingOrder.ownership,
      }
    : matchingOrder
  return {
    item: purposeItem,
    matchingOrder: purposeOrder,
  }
}

function resolveStrategyCandidates({ context, resolvers }) {
  return resolvers.map((resolve) => resolve(context)).filter(Boolean)
}

function resolveUniqueStrategyCandidate({ candidates, evidence }) {
  if (candidates.length === 1) {
    return candidates[0]
  }
  if (candidates.length > 1) {
    throw new Error(`Legacy Journal ${evidence} evidence resolves to multiple strategy owners`)
  }
  return undefined
}

function resolveExplicitJournalStrategyId({ explicitStrategyId, purposeCandidates }) {
  const normalizedStrategyId = normalizeStrategyId({
    strategyId: explicitStrategyId,
  })
  if (
    purposeCandidates.length > 0 &&
    !purposeCandidates.includes(normalizedStrategyId)
  ) {
    throw new Error(
      "Legacy Journal explicit strategy identity conflicts with order purpose evidence",
    )
  }
  return normalizedStrategyId
}

function resolveLegacyJournalModeStrategyId({ item, matchingOrder, sessions }) {
  const strategyMode = resolveLegacyJournalStrategyMode({ item,
sessions })
  const modeCandidates = resolveStrategyCandidates({
    context: { item,
matchingOrder,
strategyMode },
    resolvers: [
      resolveAggressiveJournalStrategyId,
      resolveConservativeJournalStrategyId,
      resolveLegacyPositionReducerJournalStrategyId,
    ],
  })
  const modeStrategyId = resolveUniqueStrategyCandidate({
    candidates: modeCandidates,
    evidence: "mode",
  })
  if (modeStrategyId) {return modeStrategyId}
  if (strategyMode) {
    throw new Error(
      `Legacy Journal replay cannot infer a strategy identity from mode ${strategyMode}`,
    )
  }
  throw new Error(
    "Legacy Journal replay requires an explicit strategy identity when process strategy modes are mixed or unknown",
  )
}

function resolveLegacyJournalStrategyId({ item, sessions, orders } = {}) {
  const matchingOrder = findOrderForJournalFill({ item,
orders })
  const explicitStrategyId = getExplicitJournalStrategyId({ item,
matchingOrder })
  const purposeContext = createLegacyJournalPurposeContext({ item,
matchingOrder })
  const purposeCandidates = resolveStrategyCandidates({
    context: purposeContext,
    resolvers: [
      resolveAggressiveJournalStrategyId,
      resolveConservativeJournalStrategyId,
      resolveLegacyPositionReducerJournalStrategyId,
    ],
  })
  if (typeof explicitStrategyId === "string" && explicitStrategyId.trim()) {
    return resolveExplicitJournalStrategyId({ explicitStrategyId,
purposeCandidates })
  }

  const purposeStrategyId = resolveUniqueStrategyCandidate({
    candidates: purposeCandidates,
    evidence: "purpose",
  })
  if (purposeStrategyId) {return purposeStrategyId}
  return resolveLegacyJournalModeStrategyId({ item,
matchingOrder,
sessions })
}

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
      validateConservativeRecoveryCycleEvaluations({
        recoveryCycleEvaluations,
        marketMetadata,
        requireMarket,
      })
      return {
        pausedMarkets: getConservativeStrategyPausedMarkets({
          recoveryCycleEvaluations,
        }),
      }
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
