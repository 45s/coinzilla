import { StrategyId } from "../domain/strategy-ids.js"
import { resolveAggressiveJournalStrategyId } from "../../strategies/coin-grabber/aggressive/index.js"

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
  const strategyMode = resolveLegacyJournalStrategyMode({ item, sessions })
  const context = { item, matchingOrder, strategyMode }
  const candidates = [
    resolveAggressiveJournalStrategyId(context),
    resolveConservativeJournalStrategyId(context),
    resolveLegacyPositionReducerJournalStrategyId(context),
  ].filter(Boolean)
  if (candidates.length === 1) return candidates[0]
  if (candidates.length > 1) {
    throw new Error("Legacy Journal replay evidence resolves to multiple strategy owners")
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
  resolveConservativeJournalStrategyId,
  restoreConservativeOrderCancellationState,
} from "../../strategies/coin-grabber/conservative/index.js"
import {
  assertLegacyPositionReducerJournalReplayDeferred,
  replayLegacyPositionReducerFill,
  createLegacyPositionReducerOrderOwnership,
  resolveLegacyPositionReducerJournalStrategyId,
} from "../../strategies/legacy-position-reducer/index.js"

function createLegacyPositionReducerReplayItem({ item, matchingOrder, strategyId } = {}) {
  return {
    ...item,
    strategyId,
    purpose: item.purpose ?? matchingOrder?.purpose,
    positionId: item.positionId ??
      matchingOrder?.positionId ??
      matchingOrder?.ownership?.positionId,
    cycleId: item.cycleId ??
      matchingOrder?.cycleId ??
      matchingOrder?.ownership?.cycleId,
  }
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
      item: createLegacyPositionReducerReplayItem({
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
    throw new Error("Aggressive journal replay is not supported by the Conservative recovery adapter")
  }
  throw new Error(`No strategy journal replay adapter for ${strategyId}`)
}

export function createHarvesterJournalReplayAdapters() {
  return Object.freeze({
    assertReplaySupported: assertLegacyPositionReducerJournalReplayDeferred,
    replayFill: replayJournalFill,
    replayRecoveryCycle: replayConservativeRecoveryCycle,
    createOrderOwnership: createLegacyPositionReducerOrderOwnership,
    restoreOrderCancellation: restoreConservativeOrderCancellationState,
    createTrailingBuySymbols: createConservativeTrailingBuySymbols,
  })
}
