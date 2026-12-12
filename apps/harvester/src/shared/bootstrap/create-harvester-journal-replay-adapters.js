import { StrategyId, normalizeStrategyId } from "../domain/strategy-ids.js"

function resolveLegacyJournalStrategyId({ item, sessions, orders } = {}) {
  if (typeof item?.strategyId === "string" && item.strategyId.trim()) {
    return normalizeStrategyId({ strategyId: item.strategyId })
  }
  const matchingOrder = (Array.isArray(orders) ? orders : []).find((order) =>
    (typeof item?.clientOrderId === "string" &&
      order?.clientOrderId === item.clientOrderId) ||
    (typeof item?.brokerOrderId === "string" &&
      order?.brokerOrderId === item.brokerOrderId))
  const orderStrategyId = matchingOrder?.strategyId ?? matchingOrder?.ownership?.strategyId
  if (typeof orderStrategyId === "string" && orderStrategyId.trim()) {
    return normalizeStrategyId({ strategyId: orderStrategyId })
  }
  const matchingSession = (Array.isArray(sessions) ? sessions : []).find((session) =>
    typeof item?.sessionId === "string" && session?.sessionId === item.sessionId)
  const strategyModeBySession = matchingSession?.strategyMode
  const strategyIdByLegacyMode = {
    conservative: StrategyId.COIN_GRABBER,
    aggressive: StrategyId.COIN_GRABBER_AGGRESSIVE,
    "legacy-position-reducer": StrategyId.LEGACY_POSITION_REDUCER,
    "recovery-seller": StrategyId.LEGACY_POSITION_REDUCER,
  }
  if (typeof strategyModeBySession === "string" && strategyIdByLegacyMode[strategyModeBySession]) {
    return strategyIdByLegacyMode[strategyModeBySession]
  }
  const strategyModes = new Set(
    (Array.isArray(sessions) ? sessions : [])
      .map((session) => session?.strategyMode)
      .filter((mode) => typeof mode === "string" && mode.trim()),
  )
  if (strategyModes.size !== 1) {
    throw new Error("Legacy Journal replay requires an explicit strategy identity when process strategy modes are mixed or unknown")
  }
  const [onlyStrategyMode] = strategyModes
  const strategyId = strategyIdByLegacyMode[onlyStrategyMode]
  if (!strategyId) {
    throw new Error(`Legacy Journal replay cannot infer a strategy identity from mode ${onlyStrategyMode}`)
  }
  return strategyId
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
      const strategyId = resolveLegacyJournalStrategyId({
        item,
        sessions,
        orders,
      })
      if (strategyId === StrategyId.LEGACY_POSITION_REDUCER) {
        return replayLegacyPositionReducerFill({
          item,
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
