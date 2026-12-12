import { StrategyId, normalizeStrategyId } from "../domain/strategy-ids.js"

function resolveLegacyJournalStrategyId({ item, sessions } = {}) {
  if (typeof item?.strategyId === "string" && item.strategyId.trim()) {
    return normalizeStrategyId({ strategyId: item.strategyId })
  }
  const strategyModes = new Set(
    (Array.isArray(sessions) ? sessions : [])
      .map((session) => session?.strategyMode)
      .filter((mode) => typeof mode === "string" && mode.trim()),
  )
  if (strategyModes.size !== 1) {
    throw new Error("Legacy Journal replay requires an explicit strategy identity when process strategy modes are mixed or unknown")
  }
  const [strategyMode] = strategyModes
  const strategyIdByLegacyMode = {
    conservative: StrategyId.COIN_GRABBER,
    aggressive: StrategyId.COIN_GRABBER_AGGRESSIVE,
    "legacy-position-reducer": StrategyId.LEGACY_POSITION_REDUCER,
    "recovery-seller": StrategyId.LEGACY_POSITION_REDUCER,
  }
  const strategyId = strategyIdByLegacyMode[strategyMode]
  if (!strategyId) {
    throw new Error(`Legacy Journal replay cannot infer a strategy identity from mode ${strategyMode}`)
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
    replayFill({ item, fill, sequence, market, state, sessions }) {
      const strategyId = resolveLegacyJournalStrategyId({
        item,
        sessions,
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
