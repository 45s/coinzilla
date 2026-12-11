import { isLegacyPositionReducerStrategyId } from "../../../../shared/domain/strategy-ids.js"

function defer({ symbol, reason, details = {} } = {}) {
  return {
    allowed: false,
    reason,
    details: {
      symbol,
      ...details,
    },
  }
}

const LEGACY_POSITION_REDUCER_STOP_ADMISSION_REASONS = Object.freeze({
  BUY_GATE_ACTIVE: "RECOVERY_SELLER_STOP_BUY_GATE_ACTIVE",
  PERSISTENCE_UNVERIFIED: "RECOVERY_SELLER_STOP_PERSISTENCE_UNVERIFIED",
  RECOVERY_SELL_ONLY: "RECOVERY_SELLER_STOP_RECOVERY_SELL_ONLY",
})

// Compatibility boundary: accept historical callback names only when canonical callbacks are absent.
function readLegacyPositionReducerStopAdmissionState(dependencies) {
  return {
    sellAdmissionBlocked: dependencies.isLegacyPositionReducerSellAdmissionBlocked?.() ??
      dependencies.isRecoverySellerSellAdmissionBlocked?.(),
    buyAdmissionBlocked: dependencies.isLegacyPositionReducerBuyAdmissionBlocked?.() ??
      dependencies.isRecoverySellerBuyAdmissionBlocked?.(),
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
  if (sellAdmissionBlocked === true) {
    return defer({
      symbol,
      reason: LEGACY_POSITION_REDUCER_STOP_ADMISSION_REASONS.PERSISTENCE_UNVERIFIED,
    })
  }
  if (buyAdmissionBlocked !== true) {
    return null
  }
  if (sellAdmissionBlocked !== false) {
    return defer({
      symbol,
      reason: LEGACY_POSITION_REDUCER_STOP_ADMISSION_REASONS.PERSISTENCE_UNVERIFIED,
    })
  }
  let reason
  if (order.side === "BUY") {
    reason = LEGACY_POSITION_REDUCER_STOP_ADMISSION_REASONS.BUY_GATE_ACTIVE
  } else if (order.side === "SELL" && purpose !== "RECOVERY_SELL") {
    reason = LEGACY_POSITION_REDUCER_STOP_ADMISSION_REASONS.RECOVERY_SELL_ONLY
  }
  return reason
    ? defer({
      symbol,
      reason,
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
      reason: "CONSERVATIVE_SHUTDOWN_BUY_GATE_ACTIVE",
    })
  }
  if (!shutdownRecoverySubmission) {
    return defer({
      symbol,
      reason: "CONSERVATIVE_SHUTDOWN_RECOVERY_SELL_ONLY",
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
