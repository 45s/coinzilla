import { LegacyPositionReducerBuyPolicyEvaluationError } from "./transition-error.js"
import {
  createStopAndReconcileIfOrderExists,
  getExistingOrderResult,
} from "./buy-decision-cycle.js"
import { evaluateReadyLegacyPositionReducerBuyDecision } from "./buy-decision-planning.js"

function assertStopStateProvided({ stopState }) {
  if (!stopState) {
    throw new TypeError("Legacy Position Reducer BUY policy requires a valid STOP state")
  }
}


function createBuyFailureResult({ stopState, activeOrders, marketPrice, error }) {
  const explanation = error instanceof Error && error.message
    ? `Legacy Position Reducer BUY policy failed closed: ${error.message}`
    : "Legacy Position Reducer BUY policy encountered an unmodeled condition"
  const failure = new LegacyPositionReducerBuyPolicyEvaluationError({
    symbol: marketPrice?.symbol,
    cause: error,
  })
  const result = createStopAndReconcileIfOrderExists({
    stopState,
    activeOrders,
    symbol: marketPrice?.symbol,
    explanation,
  })
  return Object.freeze({
    ...result,
    failure,
  })
}

/**
 * Evaluate one LPR BUY tranche using the established Conservative cadence,
 * configured orderQuantity, percentage-below-reference pricing and exchange
 * tick/step checks. This function is pure: it creates an intent decision only.
 *
 * activeOrders must contain only orders already resolved as owned by this LPR
 * market/cycle through OrderRegistry ownership, including matching strategyId,
 * purpose, positionId and cycleId. Shared account balance and aggregate
 * reservations remain the Trading Engine allocator's responsibility.
 *
 * @param {object} input Pure market, pair, recovery accounting, order and STOP snapshots.
 * @param {{positionId: string, quantity: string, spent: string}} [input.recoveryPosition] Reconciled recovery Position snapshot; its identity must match cycleState.positionId.
 * @returns {object} Immutable lifecycle decision and optional BUY intent.
 */
function evaluateBuyDecisionCore(options) {
  const existingOrderResult = getExistingOrderResult({
    stopState: options.stopState,
    previousDecision: options.previousDecision,
    activeOrders: options.activeOrders,
    marketPrice: options.marketPrice,
    cycleState: options.cycleState,
  })
  if (existingOrderResult) {
    return existingOrderResult
  }
  return evaluateReadyLegacyPositionReducerBuyDecision(options)
}

function normalizeBuyPolicyOptions(options = {}) {
  return {
    ...options,
    cumulativeNetSellProceeds: options.cumulativeNetSellProceeds === undefined
      ? "0"
      : options.cumulativeNetSellProceeds,
    pendingBuyCommitment: options.pendingBuyCommitment === undefined
      ? "0"
      : options.pendingBuyCommitment,
    activeOrders: options.activeOrders === undefined ? [] : options.activeOrders,
  }
}

function createBuyPolicyFailure({ options, error }) {
  return createBuyFailureResult({
    stopState: options.stopState,
    activeOrders: options.activeOrders,
    marketPrice: options.marketPrice,
    error,
  })
}

export function evaluateLegacyPositionReducerBuyDecision(options = {}) {
  const policyOptions = normalizeBuyPolicyOptions(options)
  try {
    assertStopStateProvided({
      stopState: policyOptions.stopState,
    })
  } catch (cause) {
    throw new LegacyPositionReducerBuyPolicyEvaluationError({
      symbol: policyOptions.marketPrice?.symbol,
      cause,
    })
  }
  try {
    return evaluateBuyDecisionCore(policyOptions)
  } catch (error) {
    return createBuyPolicyFailure({
      options: policyOptions,
      error,
    })
  }
}
