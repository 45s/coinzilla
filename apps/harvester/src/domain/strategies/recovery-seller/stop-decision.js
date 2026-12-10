import { ensure } from "@coinzilla/utils"

/**
 * Stable lifecycle outcomes shared by the pure Legacy Position Reducer policy.
 */
export const RECOVERY_SELLER_LIFECYCLE_OUTCOMES = Object.freeze({
  SUBMIT: "SUBMIT",
  WAIT: "WAIT",
  BLOCK: "BLOCK",
  RECONCILE: "RECONCILE",
})

/**
 * Stable reason for a condition outside the explicitly approved LPR scenarios.
 */
export const RECOVERY_SELLER_STOP_REASON_CODE = "UNEXPECTED_OR_UNMODELED_CONDITION"

const NON_TRADING_STOP_OUTCOMES = new Set([
  RECOVERY_SELLER_LIFECYCLE_OUTCOMES.WAIT,
  RECOVERY_SELLER_LIFECYCLE_OUTCOMES.RECONCILE,
])

const VALID_OUTCOMES = new Set(Object.values(RECOVERY_SELLER_LIFECYCLE_OUTCOMES))

/**
 * Build the fail-closed decision for an LPR condition outside the approved
 * domain scenarios. Callers must latch this decision before evaluating any
 * later trading action.
 *
 * @param {object} input
 * @param {string} input.explanation Safe diagnostic explanation for operator review.
 * @returns {object} Immutable global STOP decision.
 */
export function createLegacyPositionReducerStopDecision({ explanation } = {}) {
  const validatedExplanation = ensure.nonEmptyString({
    value: explanation,
    name: "explanation",
  })

  return Object.freeze({
    outcome: RECOVERY_SELLER_LIFECYCLE_OUTCOMES.BLOCK,
    reasonCode: RECOVERY_SELLER_STOP_REASON_CODE,
    explanation: validatedExplanation.trim(),
    blocksNewTradingActions: true,
    reconciliationRequired: true,
    operatorReviewRequired: true,
    sticky: true,
  })
}

/**
 * Create the initial immutable LPR STOP latch.
 *
 * There is intentionally no automatic clear operation. The owner-approved manual
 * clear path requires a fixed cause, authoritative order/fill/balance reconciliation,
 * verified accounting and a durable operator-resolution fact.
 *
 * @returns {{ status: "CLEAR", decision: null }} Initial lifecycle STOP state.
 */
export function createLegacyPositionReducerStopState() {
  return Object.freeze({
    status: "CLEAR",
    decision: null,
  })
}

function isValidStopDecision(decision) {
  return Boolean(
    decision &&
    typeof decision === "object" &&
    !Array.isArray(decision) &&
    decision.outcome === RECOVERY_SELLER_LIFECYCLE_OUTCOMES.BLOCK &&
    decision.reasonCode === RECOVERY_SELLER_STOP_REASON_CODE &&
    typeof decision.explanation === "string" &&
    decision.explanation.trim().length > 0 &&
    decision.blocksNewTradingActions === true &&
    decision.reconciliationRequired === true &&
    decision.operatorReviewRequired === true &&
    decision.sticky === true
  )
}

function assertStopState({ state } = {}) {
  ensure.object({
    value: state,
    name: "state",
    errMsg: "Legacy Position Reducer STOP gate requires a valid STOP state",
  })
  if (state.status === "CLEAR" && state.decision === null) {
    return
  }
  if (state.status === "STOPPED" && isValidStopDecision(state.decision)) {
    return
  }
  throw new TypeError("Legacy Position Reducer STOP gate requires a valid STOP state")
}

/**
 * Validate a STOP snapshot without changing its state.
 *
 * @param {object} input
 * @param {object} input.state STOP state snapshot.
 * @returns {object} The validated STOP state.
 */
export function assertLegacyPositionReducerStopState({ state } = {}) {
  assertStopState({
    state,
  })
  return state
}

function isValidLifecycleDecision(decision) {
  return Boolean(
    decision &&
    typeof decision === "object" &&
    !Array.isArray(decision) &&
    VALID_OUTCOMES.has(decision.outcome) &&
    typeof decision.reasonCode === "string" &&
    decision.reasonCode.trim().length > 0
  )
}

/**
 * Latch the first global STOP decision. Subsequent STOP observations cannot
 * replace its evidence or return the lifecycle to a clear state.
 *
 * @param {object} input
 * @param {object} input.state Current immutable STOP state.
 * @param {object} input.decision Output of createLegacyPositionReducerStopDecision().
 * @returns {object} Immutable STOP state.
 */
export function latchLegacyPositionReducerStop({ state, decision } = {}) {
  assertStopState({ state })
  if (state.status === "STOPPED") {
    return state
  }
  if (!isValidStopDecision(decision)) {
    throw new TypeError("Legacy Position Reducer STOP latch requires a sticky global STOP decision")
  }
  return Object.freeze({
    status: "STOPPED",
    decision,
  })
}


function assertCanonicalOperatorIdentity({ value, field }) {
  const identity = ensure.nonEmptyString({
    value,
    name: field,
    errMsg: `Legacy Position Reducer STOP reset requires a canonical ${field}`,
  })
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(identity)) {
    throw new TypeError(`Legacy Position Reducer STOP reset requires a canonical ${field}`)
  }
}

function assertZeroCount({ value, field }) {
  ensure.nonNegativeInteger({
    value,
    name: field,
    errMsg: `Legacy Position Reducer STOP reset requires a non-negative safe integer for ${field}`,
  })
  if (value !== 0) {
    throw new Error(`Legacy Position Reducer STOP reset is blocked by unresolved ${field}`)
  }
}

function assertStopReconciliationEvidence({ reconciliation }) {
  ensure.object({
    value: reconciliation,
    name: "reconciliation",
    errMsg: "Legacy Position Reducer STOP reset requires authoritative order, fill and balance reconciliation",
  })
  if (reconciliation.ordersReconciled !== true ||
      reconciliation.fillsReconciled !== true ||
      reconciliation.balancesReconciled !== true) {
    throw new Error("Legacy Position Reducer STOP reset requires authoritative order, fill and balance reconciliation")
  }
  assertZeroCount({
    value: reconciliation.unresolvedOrderCount,
    field: "orders",
  })
  assertZeroCount({
    value: reconciliation.unresolvedFillCount,
    field: "fills",
  })
  assertZeroCount({
    value: reconciliation.balanceDiscrepancyCount,
    field: "balance discrepancies",
  })
}

function assertStopAccountingEvidence({ accounting }) {
  ensure.object({
    value: accounting,
    name: "accounting",
    errMsg: "Legacy Position Reducer STOP reset requires accounting must be verified",
  })
  if (accounting.verified !== true) {
    throw new Error("Legacy Position Reducer STOP reset requires accounting must be verified")
  }
  for (const field of ["portfolioConsistent", "legacyConsistent", "reservationsConsistent"]) {
    if (accounting[field] !== true) {
      throw new Error(`Legacy Position Reducer STOP reset requires ${field} accounting verification`)
    }
  }
}

/**
 * Clear a latched STOP only after an explicit operator action and complete
 * exchange/accounting reconciliation. Persistence of the resolution fact is
 * owned by the application use case; callers must persist before replacing
 * their active state with this returned clear state.
 *
 * @param {object} input
 * @param {object} input.state Current immutable STOP state.
 * @param {string} input.operatorId Stable operator identity.
 * @param {string} input.actionId Unique operator action identity.
 * @param {boolean} input.causeFixed True only after the original cause is fixed.
 * @param {object} input.reconciliation Authoritative order/fill/balance reconciliation result.
 * @param {object} input.accounting Verified Portfolio, legacy and reservation accounting result.
 * @returns {{ status: "CLEAR", decision: null }} New immutable clear state.
 * @throws {TypeError|Error} If any reset prerequisite is missing or unresolved.
 */
export function resolveLegacyPositionReducerStopState({
  state,
  operatorId,
  actionId,
  causeFixed,
  reconciliation,
  accounting,
} = {}) {
  assertStopState({ state })
  if (state.status !== "STOPPED") {
    throw new Error("Only a stopped Legacy Position Reducer state may be resolved")
  }
  assertCanonicalOperatorIdentity({
    value: operatorId,
    field: "operator identity",
  })
  assertCanonicalOperatorIdentity({
    value: actionId,
    field: "operator action identity",
  })
  if (causeFixed !== true) {
    throw new Error("Legacy Position Reducer STOP reset requires the underlying cause must be fixed")
  }
  assertStopReconciliationEvidence({ reconciliation })
  assertStopAccountingEvidence({ accounting })
  return createLegacyPositionReducerStopState()
}
/**
 * Apply the global STOP gate to one lifecycle decision.
 *
 * While STOP is active, only WAIT and RECONCILE may proceed because neither
 * initiates a new trading action. SUBMIT, BLOCK, missing decisions and
 * unsupported outcomes retain the original STOP decision. An invalid or
 * missing decision while clear creates and latches a global STOP.
 *
 * @param {object} input
 * @param {object} input.stopState Current immutable STOP state.
 * @param {object} [input.decision] Candidate pure lifecycle decision.
 * @returns {{ stopState: object, decision: object }} Immutable gated result.
 */
export function applyLegacyPositionReducerStopGate({ stopState, decision } = {}) {
  assertStopState({
    state: stopState,
  })

  if (stopState.status === "STOPPED") {
    if (isValidLifecycleDecision(decision) && NON_TRADING_STOP_OUTCOMES.has(decision.outcome)) {
      return Object.freeze({
        stopState,
        decision,
      })
    }
    return Object.freeze({
      stopState,
      decision: stopState.decision,
    })
  }

  if (!isValidLifecycleDecision(decision) ||
      (decision.reasonCode === RECOVERY_SELLER_STOP_REASON_CODE && !isValidStopDecision(decision))) {
    const stopDecision = createLegacyPositionReducerStopDecision({
      explanation: "Legacy Position Reducer policy produced a missing, invalid, or unsupported lifecycle decision",
    })
    const nextStopState = latchLegacyPositionReducerStop({
      state: stopState,
      decision: stopDecision,
    })
    return Object.freeze({
      stopState: nextStopState,
      decision: stopDecision,
    })
  }

  if (isValidStopDecision(decision)) {
    const nextStopState = latchLegacyPositionReducerStop({
      state: stopState,
      decision,
    })
    return Object.freeze({
      stopState: nextStopState,
      decision,
    })
  }

  return Object.freeze({
    stopState,
    decision,
  })
}

// Historical source-level API aliases retained for existing domain consumers.
export const createRecoverySellerStopDecision = createLegacyPositionReducerStopDecision
export const createRecoverySellerStopState = createLegacyPositionReducerStopState
export const assertRecoverySellerStopState = assertLegacyPositionReducerStopState
export const latchRecoverySellerStop = latchLegacyPositionReducerStop
export const resolveRecoverySellerStopState = resolveLegacyPositionReducerStopState
export const applyRecoverySellerStopGate = applyLegacyPositionReducerStopGate
