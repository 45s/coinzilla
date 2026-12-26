import {
  applyLegacyPositionReducerStopGate,
  createLegacyPositionReducerStopDecision,
  latchLegacyPositionReducerStop,
  LEGACY_POSITION_REDUCER_LIFECYCLE_OUTCOMES,
} from "./stop-decision.js"

const OUTCOME_VALUES = Object.freeze(Object.values(LEGACY_POSITION_REDUCER_LIFECYCLE_OUTCOMES))

/**
 * Allowed transitions within one order lifecycle. A new order intent starts
 * a fresh order lifecycle only after the caller has authoritatively reconciled
 * the prior order. The separate one-SELL-per-cycle invariant belongs to the
 * cycle policy, not this per-order transition contract.
 */
const ALLOWED_TRANSITIONS = Object.freeze({
  SUBMIT: Object.freeze(["WAIT", "RECONCILE", "BLOCK"]),
  WAIT: Object.freeze(["WAIT", "RECONCILE", "BLOCK"]),
  RECONCILE: Object.freeze(["RECONCILE", "WAIT", "BLOCK"]),
  BLOCK: Object.freeze(["BLOCK", "WAIT", "RECONCILE"]),
})

function isNonEmptyString(value) {
  return typeof value === "string" && value.trim().length > 0
}

function isIdentityFreeReconciliationWait({ outcome, reasonCode, orderIdentity }) {
  return outcome === LEGACY_POSITION_REDUCER_LIFECYCLE_OUTCOMES.WAIT &&
    reasonCode === "RECONCILIATION_INCOMPLETE" &&
    orderIdentity === undefined
}

function validateOrderIdentity({ outcome, reasonCode, orderIdentity }) {
  if (isIdentityFreeReconciliationWait({
    outcome,
    reasonCode,
    orderIdentity,
  })) {
    return undefined
  }
  if (outcome !== LEGACY_POSITION_REDUCER_LIFECYCLE_OUTCOMES.WAIT &&
      outcome !== LEGACY_POSITION_REDUCER_LIFECYCLE_OUTCOMES.RECONCILE) {
    if (orderIdentity !== undefined) {
      throw new TypeError(`${outcome} must not carry an existing order identity`)
    }
    return undefined
  }

  if (!orderIdentity || typeof orderIdentity !== "object" || Array.isArray(orderIdentity) ||
      !isNonEmptyString(orderIdentity.clientOrderId)) {
    throw new TypeError(`${outcome} requires clientOrderId in orderIdentity`)
  }

  if (outcome === LEGACY_POSITION_REDUCER_LIFECYCLE_OUTCOMES.WAIT &&
      !isNonEmptyString(orderIdentity.brokerOrderId)) {
    throw new TypeError("WAIT requires clientOrderId and brokerOrderId")
  }
  if (orderIdentity.brokerOrderId !== undefined &&
      !isNonEmptyString(orderIdentity.brokerOrderId)) {
    throw new TypeError("orderIdentity.brokerOrderId must be a non-empty string when provided")
  }

  return Object.freeze({
    clientOrderId: orderIdentity.clientOrderId,
    ...(orderIdentity.brokerOrderId === undefined
      ? {}
      : { brokerOrderId: orderIdentity.brokerOrderId }),
  })
}

function isValidLifecycleDecision(decision) {
  if (!decision ||
      typeof decision !== "object" ||
      Array.isArray(decision) ||
      !OUTCOME_VALUES.includes(decision.outcome) ||
      !isNonEmptyString(decision.reasonCode) ||
      !isNonEmptyString(decision.explanation)) {
    return false
  }

  try {
    const orderIdentity = validateOrderIdentity({
      outcome: decision.outcome,
      reasonCode: decision.reasonCode,
      orderIdentity: decision.orderIdentity,
    })
    if (isIdentityFreeReconciliationWait({
      outcome: decision.outcome,
      reasonCode: decision.reasonCode,
      orderIdentity: decision.orderIdentity,
    })) {
      return true
    }
    if (
      decision.outcome === LEGACY_POSITION_REDUCER_LIFECYCLE_OUTCOMES.WAIT ||
      decision.outcome === LEGACY_POSITION_REDUCER_LIFECYCLE_OUTCOMES.RECONCILE
    ) {
      return orderIdentity !== undefined
    }
    return true
  } catch {
    return false
  }
}

/**
 * Create one immutable, deterministic LPR lifecycle outcome.
 *
 * - SUBMIT: permission to hand one eligible new order intent to the shared engine.
 * - WAIT: no new trading action until an acknowledged active order updates or account reconciliation completes.
 * - BLOCK: no new trading action is permitted for this evaluation.
 * - RECONCILE: only non-trading reconciliation of an existing order may continue.
 *
 * WAIT for an existing order requires both client and broker identities.
 * WAIT / RECONCILIATION_INCOMPLETE has no order identity because it waits for
 * account reconciliation, not for an owned order. RECONCILE always requires
 * the original client identity and accepts a broker identity when one is known.
 *
 * @param {object} input
 * @param {"SUBMIT"|"WAIT"|"BLOCK"|"RECONCILE"} input.outcome Lifecycle outcome.
 * @param {string} input.reasonCode Stable deterministic reason code.
 * @param {string} input.explanation Actionable diagnostic explanation.
 * @param {{clientOrderId: string, brokerOrderId?: string}} [input.orderIdentity] Existing order identity for WAIT/RECONCILE.
 * @returns {object} Immutable lifecycle decision.
 */
export function createLegacyPositionReducerLifecycleDecision({
  outcome,
  reasonCode,
  explanation,
  orderIdentity,
} = {}) {
  if (!OUTCOME_VALUES.includes(outcome)) {
    throw new TypeError("outcome must be one of SUBMIT, WAIT, BLOCK, RECONCILE")
  }
  if (!isNonEmptyString(reasonCode)) {
    throw new TypeError("reasonCode must be a non-empty string")
  }
  if (!isNonEmptyString(explanation)) {
    throw new TypeError("explanation must be a non-empty string")
  }

  const validatedOrderIdentity = validateOrderIdentity({
    outcome,
    reasonCode,
    orderIdentity,
  })
  return Object.freeze({
    outcome,
    reasonCode: reasonCode.trim(),
    explanation: explanation.trim(),
    ...(validatedOrderIdentity === undefined
      ? {}
      : { orderIdentity: validatedOrderIdentity }),
  })
}

function createTransitionStop({ previousDecision, nextDecision }) {
  return createLegacyPositionReducerStopDecision({
    explanation: `Unsupported Legacy Position Reducer lifecycle transition ${previousDecision.outcome} → ${nextDecision.outcome}`,
  })
}

/**
 * Apply one decision transition and the global sticky STOP gate.
 *
 * A missing/invalid decision, invalid prior decision, or transition outside
 * ALLOWED_TRANSITIONS latches global STOP. While stopped, only valid WAIT and
 * RECONCILE decisions are returned; all new trading decisions remain BLOCKED.
 *
 * Passing no previousDecision means the caller has already established a new
 * order-intent lifecycle after authoritative terminal reconciliation of the
 * prior order. This permits multiple sequential BUY tranches in one recovery
 * cycle. The caller must separately enforce one terminal SELL per cycle and
 * must prove prior order/fill reconciliation before starting another order.
 *
 * @param {object} input
 * @param {object} input.stopState Current immutable global STOP state.
 * @param {object} [input.previousDecision] Previous decision in this same cycle.
 * @param {object} input.nextDecision Candidate next lifecycle decision.
 * @returns {{stopState: object, decision: object}} Immutable transition result.
 */
export function applyLegacyPositionReducerLifecycleTransition({
  stopState,
  previousDecision,
  nextDecision,
} = {}) {
  if (!isValidLifecycleDecision(nextDecision)) {
    const stopDecision = createLegacyPositionReducerStopDecision({
      explanation: "Legacy Position Reducer policy produced a missing or invalid lifecycle decision",
    })
    return applyLegacyPositionReducerStopGate({
      stopState,
      decision: stopDecision,
    })
  }

  const gated = applyLegacyPositionReducerStopGate({
    stopState,
    decision: nextDecision,
  })
  if (gated.stopState.status === "STOPPED") {
    return gated
  }

  if (previousDecision === undefined || previousDecision === null) {
    return gated
  }

  if (!isValidLifecycleDecision(previousDecision)) {
    const stopDecision = createLegacyPositionReducerStopDecision({
      explanation: "Legacy Position Reducer lifecycle contains a missing or invalid previous decision",
    })
    return applyLegacyPositionReducerStopGate({
      stopState: gated.stopState,
      decision: stopDecision,
    })
  }

  if (!ALLOWED_TRANSITIONS[previousDecision.outcome].includes(nextDecision.outcome)) {
    return applyLegacyPositionReducerStopGate({
      stopState: gated.stopState,
      decision: createTransitionStop({
        previousDecision,
        nextDecision,
      }),
    })
  }

  return gated
}


/**
 * Latch the first global STOP observation while retaining a separate
 * non-trading RECONCILE decision for the original unresolved order.
 *
 * This is the required path for a lost/unknown submission acknowledgement:
 * STOP blocks every new BUY/SELL, but the original order identity remains
 * available for canonical broker reconciliation. A missing brokerOrderId is
 * valid here because the clientOrderId is the original Harvester identity.
 *
 * @param {object} input
 * @param {object} input.stopState Current immutable global STOP state.
 * @param {{clientOrderId: string, brokerOrderId?: string}} input.orderIdentity Existing unresolved order identity.
 * @param {string} input.explanation Diagnostic evidence for operator review.
 * @returns {{stopState: object, stopDecision: object, decision: object}} Immutable STOP and reconciliation result.
 */
export function createLegacyPositionReducerStopAndReconcileDecision({
  stopState,
  orderIdentity,
  explanation,
} = {}) {
  const stopDecision = createLegacyPositionReducerStopDecision({
    explanation,
  })
  const latchedState = latchLegacyPositionReducerStop({
    state: stopState,
    decision: stopDecision,
  })
  const reconcileDecision = createLegacyPositionReducerLifecycleDecision({
    outcome: LEGACY_POSITION_REDUCER_LIFECYCLE_OUTCOMES.RECONCILE,
    reasonCode: "RECONCILIATION_REQUIRED_AFTER_GLOBAL_STOP",
    explanation,
    orderIdentity,
  })
  const gated = applyLegacyPositionReducerLifecycleTransition({
    stopState: latchedState,
    nextDecision: reconcileDecision,
  })

  return Object.freeze({
    stopState: gated.stopState,
    stopDecision: gated.stopState.decision,
    decision: gated.decision,
  })
}
