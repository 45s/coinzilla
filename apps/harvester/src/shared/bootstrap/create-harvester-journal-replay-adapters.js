import { StrategyId, normalizeStrategyId } from "../domain/strategy-ids.js"

const strategyIdByLegacyMode = Object.freeze({
  conservative: StrategyId.COIN_GRABBER,
  aggressive: StrategyId.COIN_GRABBER_AGGRESSIVE,
  "legacy-position-reducer": StrategyId.LEGACY_POSITION_REDUCER,
  "recovery-seller": StrategyId.LEGACY_POSITION_REDUCER,
})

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


function resolveLegacyJournalStrategyIdFromPurpose({ purpose, cycleId } = {}) {
  if (purpose === "GRID_BUY" || purpose === "GRID_SELL") {
    return StrategyId.COIN_GRABBER_AGGRESSIVE
  }
  if (purpose === "CONSERVATIVE_BUY" || purpose === "CONSERVATIVE_SELL") {
    return StrategyId.COIN_GRABBER
  }
  if (purpose === "RECOVERY_BUY" ||
      (purpose === "RECOVERY_SELL" && typeof cycleId === "string" && cycleId.trim())) {
    return StrategyId.LEGACY_POSITION_REDUCER
  }
  return undefined
}

function resolveLegacyJournalStrategyId({ item, sessions, orders } = {}) {
  const matchingOrder = findOrderForJournalFill({
    item,
    orders,
  })
  const strategyId = item?.strategyId ??
    matchingOrder?.strategyId ??
    matchingOrder?.ownership?.strategyId
  if (typeof strategyId === "string" && strategyId.trim()) {
    return normalizeStrategyId({ strategyId })
  }
  const purpose = item?.purpose ?? matchingOrder?.purpose
  const cycleId = item?.cycleId ?? matchingOrder?.cycleId ?? matchingOrder?.ownership?.cycleId
  const purposeStrategyId = resolveLegacyJournalStrategyIdFromPurpose({
    purpose,
    cycleId,
  })
  if (purposeStrategyId) {
    return purposeStrategyId
  }
  const strategyMode = resolveLegacyJournalStrategyMode({
    item,
    sessions,
  })
  if (strategyIdByLegacyMode[strategyMode]) {
    return strategyIdByLegacyMode[strategyMode]
  }
  if (strategyMode) {
    throw new Error(`Legacy Journal replay cannot infer a strategy identity from mode ${strategyMode}`)
  }
  throw new Error("Legacy Journal replay requires an explicit strategy identity when process strategy modes are mixed or unknown")
}

import {
  replayConservativeFill,
  replayConservativeRecoveryCycle,
  createConservativeTrailingBuySymbols,
} from "../../strategies/coin-grabber/conservative/index.js"
import {
  assertLegacyPositionReducerJournalReplayDeferred,
  replayLegacyPositionReducerFill,
  createLegacyPositionReducerOrderOwnership,
} from "../../strategies/legacy-position-reducer/index.js"

export function createHarvesterJournalReplayAdapters() {
  return Object.freeze({
    assertLegacyPositionReducerJournalReplayDeferred,
    replayFill({ item, fill, sequence, market, state, sessions, orders }) {
      if (typeof item.purpose === "string" && /AGGRESSIVE|GRID/.test(item.purpose)) {
        throw new Error("Aggressive journal replay is not supported by the Conservative recovery adapter")
      }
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
        const replayItem = {
          ...item,
          strategyId,
          purpose: item.purpose ?? matchingOrder?.purpose,
          positionId: item.positionId ?? matchingOrder?.positionId ?? matchingOrder?.ownership?.positionId,
          cycleId: item.cycleId ?? matchingOrder?.cycleId ?? matchingOrder?.ownership?.cycleId,
        }
        return replayLegacyPositionReducerFill({
          item: replayItem,
          fill,
          market,
          sequence,
          state,
        })
      }
      if (strategyId === StrategyId.COIN_GRABBER) {
        if (typeof item.purpose === "string" && /AGGRESSIVE|GRID/.test(item.purpose)) {
          throw new Error("Aggressive journal replay is not supported by the Conservative recovery adapter")
        }
        return replayConservativeFill({
          item,
          fill,
          market,
          sequence,
          state,
        })
      }
      if (strategyId === StrategyId.COIN_GRABBER_AGGRESSIVE) {
        throw new Error("Aggressive journal replay is not supported by the Conservative recovery adapter")
      }
      throw new Error(`No strategy journal replay adapter for ${strategyId}`)
    },
    replayRecoveryCycle: replayConservativeRecoveryCycle,
    createLegacyPositionReducerOrderOwnership,
    createTrailingBuySymbols: createConservativeTrailingBuySymbols,
  })
}
