import { StrategyId, normalizeStrategyId } from "../domain/strategy-ids.js"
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
    replayFill({ item, fill, sequence, market, state }) {
      const strategyId = normalizeStrategyId({ strategyId: item.strategyId })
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
      throw new Error(`No strategy journal replay adapter for ${strategyId}`)
    },
    replayRecoveryCycle: replayConservativeRecoveryCycle,
    createLegacyPositionReducerOrderOwnership,
    createTrailingBuySymbols: createConservativeTrailingBuySymbols,
  })
}
