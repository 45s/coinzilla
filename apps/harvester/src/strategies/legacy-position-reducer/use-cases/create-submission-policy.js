import { isLegacyPositionReducerStrategyId } from "../../../shared/domain/strategy-ids.js"

import { LegacyPositionReducerTransitionError, LEGACY_POSITION_REDUCER_TRANSITION_ERROR_CODES } from "../domain/transition-error.js"
function defer({ symbol, reason, explanation, details = {} } = {}) {
  if (typeof explanation !== "string" || !explanation.startsWith("REASON: ")) {
    throw new LegacyPositionReducerTransitionError({ message: "LPR submission deferrals require an explanatory REASON",
code: LEGACY_POSITION_REDUCER_TRANSITION_ERROR_CODES.SUBMISSION_DEFERRAL_EXPLANATION_MISSING,
stage: "LPR_SUBMISSION_DEFERRAL",
operation: "createLegacyPositionReducerSubmissionPolicy" })
  }
  return {
    allowed: false,
    reason,
    explanation,
    details: {
      symbol,
      ...details,
    },
  }
}

const LPR_STOP_ADMISSION_REASONS = Object.freeze({
  BUY_GATE_ACTIVE: "LPR_STOP_BUY_GATE_ACTIVE",
  PERSISTENCE_UNVERIFIED: "LPR_STOP_PERSISTENCE_UNVERIFIED",
  RECOVERY_SELL_ONLY: "LPR_STOP_RECOVERY_SELL_ONLY",
})

function readLegacyPositionReducerStopAdmissionState(dependencies) {
  return {
    sellAdmissionBlocked: dependencies.isLegacyPositionReducerSellAdmissionBlocked?.(),
    buyAdmissionBlocked: dependencies.isLegacyPositionReducerBuyAdmissionBlocked?.(),
  }
}

function getLegacyPositionReducerStopSubmissionBlocker({
  dependencies,
  order,
  purpose,
  ownership,
  symbol,
} = {}) {
  if (!isLegacyPositionReducerStrategyId(ownership?.strategyId)) {
    return null
  }
  const { sellAdmissionBlocked, buyAdmissionBlocked } =
    readLegacyPositionReducerStopAdmissionState(dependencies)
  const gateDetails = {
    orderSide: order.side,
    purpose,
    sellAdmissionBlocked,
    buyAdmissionBlocked,
  }
  if (sellAdmissionBlocked === true) {
    return defer({
      symbol,
      reason: LPR_STOP_ADMISSION_REASONS.PERSISTENCE_UNVERIFIED,
      explanation: "REASON: LPR submission deferred because the durable STOP latch is pending; SELL admission remains closed until the STOP fact is confirmed.",
      details: gateDetails,
    })
  }
  if (buyAdmissionBlocked !== true) {
    return null
  }
  if (sellAdmissionBlocked !== false) {
    return defer({
      symbol,
      reason: LPR_STOP_ADMISSION_REASONS.PERSISTENCE_UNVERIFIED,
      explanation: "REASON: LPR submission deferred because SELL admission is not explicitly confirmed as open; the STOP gate fails closed until the durable state is verified.",
      details: gateDetails,
    })
  }
  let reason
  let explanation
  if (order.side === "BUY") {
    reason = LPR_STOP_ADMISSION_REASONS.BUY_GATE_ACTIVE
    explanation = "REASON: LPR BUY skipped because the durable STOP BUY-admission gate is active; new quote spending is blocked while eligible recovery SELL remains allowed."
  } else if (order.side === "SELL" && purpose !== "RECOVERY_SELL") {
    reason = LPR_STOP_ADMISSION_REASONS.RECOVERY_SELL_ONLY
    explanation = `REASON: LPR SELL skipped because STOP permits only orders with purpose RECOVERY_SELL; received purpose ${purpose ?? "undefined"}.`
  }
  return reason
    ? defer({
      symbol,
      reason,
      explanation,
      details: gateDetails,
    })
    : null
}


function getLegacyPositionReducerShutdownSubmissionBlocker({
  dependencies,
  order,
  symbol,
  shutdownRecoverySubmission,
} = {}) {
  if (dependencies.state.shutdownBuyGate !== true) {
    return null
  }
  if (order.side === "BUY") {
    return defer({
      symbol,
      reason: "LPR_SHUTDOWN_BUY_GATE_ACTIVE",
      explanation: "REASON: LPR BUY blocked because the shutdown BUY-admission gate is active.",
      details: {
        orderSide: order.side,
        shutdownRecoverySubmission,
      },
    })
  }
  if (!shutdownRecoverySubmission) {
    return defer({
      symbol,
      reason: "LPR_SHUTDOWN_RECOVERY_SELL_ONLY",
      explanation: "REASON: LPR SELL blocked during shutdown because the submission is not an authorized recovery SELL.",
      details: {
        orderSide: order.side,
        shutdownRecoverySubmission,
      },
    })
  }
  return null
}

export function createLegacyPositionReducerSubmissionPolicy() {
  return Object.freeze({
    isRecoverySell({ order, purpose } = {}) {
      return order?.side === "SELL" && purpose === "RECOVERY_SELL"
    },
    getStopAdmissionBlocker: getLegacyPositionReducerStopSubmissionBlocker,
    getShutdownSubmissionBlocker: getLegacyPositionReducerShutdownSubmissionBlocker,
  })
}
