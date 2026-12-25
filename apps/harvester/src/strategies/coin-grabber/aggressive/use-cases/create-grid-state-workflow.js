import { createAggressiveGridRuntimeState } from "../domain/grid-runtime-state.js"

import { createAggressiveStrategyError, AGGRESSIVE_STRATEGY_ERROR_CODES } from "../domain/strategy-error.js"
const aggressiveInventoryBasisLedgersBySharedState = new WeakMap()
const aggressiveGridStatesBySharedState = new WeakMap()

export function getAggressiveInventoryBasisLedgers({ state } = {}) {
  if (state.aggressiveInventoryBasisLedgers instanceof Map) {
    return state.aggressiveInventoryBasisLedgers
  }
  let ledgers = aggressiveInventoryBasisLedgersBySharedState.get(state)
  if (!ledgers) {
    ledgers = new Map()
    aggressiveInventoryBasisLedgersBySharedState.set(state, ledgers)
  }
  return ledgers
}

export function getAggressiveGridStates({ state } = {}) {
  if (state.aggressiveGridStates instanceof Map) {
    return state.aggressiveGridStates
  }
  let gridStates = aggressiveGridStatesBySharedState.get(state)
  if (!gridStates) {
    gridStates = new Map()
    aggressiveGridStatesBySharedState.set(state, gridStates)
  }
  return gridStates
}

function validateAggressiveGridTransitionInput({
  marketId,
  gridDepth,
  transition,
} = {}) {
  if (typeof marketId !== "string" || !marketId.trim()) {
    throw new TypeError("Aggressive grid state transition requires marketId")
  }
  if (!Number.isSafeInteger(gridDepth) || gridDepth < 1 || gridDepth > 20) {
    throw new RangeError("Aggressive grid state transition gridDepth must be an integer from 1 to 20")
  }
  if (typeof transition !== "function") {
    throw new TypeError("Aggressive grid state transition requires a transition function")
  }
}

export function createAggressiveGridStateWorkflow({
  state,
  enqueueTransition,
} = {}) {
  const transitionAggressiveGridState = ({
    marketId,
    gridDepth,
    transition,
  } = {}) => {
    validateAggressiveGridTransitionInput({
      marketId,
      gridDepth,
      transition,
    })
    return enqueueTransition(() => {
      const gridStates = getAggressiveGridStates({ state })
      const currentState = gridStates.get(marketId) ??
        createAggressiveGridRuntimeState({ gridDepth })
      if (currentState.gridDepth !== gridDepth) {
        throw createAggressiveStrategyError({ code: AGGRESSIVE_STRATEGY_ERROR_CODES.GRID_DEPTH_CHANGE_DURING_ACTIVE_STATE,
message: "REASON: Aggressive grid state gridDepth cannot change during an active account market state" })
      }
      const nextState = transition(currentState)
      if (!nextState || typeof nextState !== "object" ||
        !Object.isFrozen(nextState) || nextState.gridDepth !== gridDepth) {
        throw new TypeError("Aggressive grid state transition must return an immutable state with matching gridDepth")
      }
      gridStates.set(marketId, nextState)
      return nextState
    })
  }
  const getAggressiveGridState = ({ marketId } = {}) => {
    if (typeof marketId !== "string" || !marketId.trim()) {
      throw new TypeError("Aggressive grid state lookup requires marketId")
    }
    return getAggressiveGridStates({
      state,
    }).get(marketId)
  }
  return {
    getAggressiveGridState,
    transitionAggressiveGridState,
  }
}
