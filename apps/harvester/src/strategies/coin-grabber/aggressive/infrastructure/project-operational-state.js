import { StrategyId, normalizeStrategyId } from "../../../../shared/domain/strategy-ids.js"

import { createAggressiveStrategyError, AGGRESSIVE_STRATEGY_ERROR_CODES } from "../domain/strategy-error.js"
function isAggressiveStrategyId(strategyId) {
  try {
    return normalizeStrategyId({ strategyId }) === StrategyId.COIN_GRABBER_AGGRESSIVE
  } catch {
    return false
  }
}

function assertAggressiveExecutionFillOwnership({ record, intent }) {
  const { data } = record
  if (!intent ||
      intent.clientOrderId !== data.clientOrderId ||
      !isAggressiveStrategyId(intent.strategyId) ||
      !["GRID_BUY", "GRID_SELL"].includes(intent.purpose) ||
      intent.marketId !== data.marketId ||
      intent.symbol !== data.symbol ||
      intent.side !== data.side) {
    throw createAggressiveStrategyError({ code: AGGRESSIVE_STRATEGY_ERROR_CODES.DURABLE_FILL_OWNERSHIP_INVALID, message: "Aggressive execution fill has missing or contradictory durable grid-order ownership" })
  }
}

function projectAggressiveExecutionFill({ record, projectionState, strategyState }) {
  const { clientOrderId } = record.data
  const intent = clientOrderId == null
    ? undefined
    : projectionState.orderIntents.get(clientOrderId)
  const owner = intent?.strategyId ?? record.data.strategyId
  if (!isAggressiveStrategyId(owner)) {
    return false
  }
  assertAggressiveExecutionFillOwnership({
    record,
    intent,
  })
  strategyState.executionFills.push(Object.freeze({
    ...record.data,
    factId: record.factId,
    sequence: record.sequence,
    strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
    purpose: intent.purpose,
  }))
  return true
}

/** Owns the durable execution-fill projection for Aggressive grid orders. */
export function createAggressiveOperationalStateProjector() {
  return Object.freeze({
    strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
    createState() {
      return {
        executionFills: [],
      }
    },
    supportsFactType(factType) {
      return factType === "EXECUTION_FILL_APPLIED"
    },
    projectRecord({ record, projectionState, strategyState } = {}) {
      if (record.factType !== "EXECUTION_FILL_APPLIED") {
        return false
      }
      return projectAggressiveExecutionFill({
        record,
        projectionState,
        strategyState,
      })
    },
    createProjection({ strategyState } = {}) {
      return {
        executionFills: Object.freeze([...strategyState.executionFills]),
      }
    },
  })
}
