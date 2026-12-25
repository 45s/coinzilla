import {
  LegacyPositionReducerTransitionError,
  LEGACY_POSITION_REDUCER_TRANSITION_ERROR_CODES,
} from "./transition-error.js"

export const LEGACY_POSITION_REDUCER_STOP_PRODUCER = "LEGACY_POSITION_REDUCER_STOP_WORKFLOW"
export const LEGACY_POSITION_REDUCER_STOP_REASON = "LEGACY_POSITION_REDUCER_UNEXPECTED_CONDITION"

const LEGACY_LPR_STOP_PRODUCER = "RECOVERY_SELLER_STOP_WORKFLOW"
const LEGACY_LPR_STOP_REASON = "RECOVERY_SELLER_UNEXPECTED_CONDITION"

export function isLegacyPositionReducerStopBlocker(raisedFact) {
  const data = raisedFact?.data
  const isCanonical = data?.producer === LEGACY_POSITION_REDUCER_STOP_PRODUCER &&
    data.reason === LEGACY_POSITION_REDUCER_STOP_REASON
  const isHistorical = (
    data?.producer === LEGACY_LPR_STOP_PRODUCER ||
    data?.producer === undefined
  ) && data?.reason === LEGACY_LPR_STOP_REASON
  return isCanonical || isHistorical
}

function createStopFactError({ message, code, producer, reason, operation = "validateLegacyPositionReducerStopRaised" } = {}) {
  return new LegacyPositionReducerTransitionError({
    message,
    code,
    stage: "LPR_STOP_FACT_VALIDATION",
    operation,
    context: {
      ...(producer === undefined || producer === null ? {} : { producer }),
      ...(reason === undefined || reason === null ? {} : { reason }),
    },
  })
}

export function validateLegacyPositionReducerStopRaised({ producer, reason }) {
  if (
    producer === LEGACY_LPR_STOP_PRODUCER ||
    (
      (producer === undefined || producer === null) &&
      reason === LEGACY_LPR_STOP_REASON
    )
  ) {
    throw createStopFactError({
      message: "Historical LPR compatibility producer identifier RECOVERY_SELLER_STOP_WORKFLOW is read-only; new writes must use LEGACY_POSITION_REDUCER_STOP_WORKFLOW",
      code: LEGACY_POSITION_REDUCER_TRANSITION_ERROR_CODES.STOP_RAISED_FACT_INVALID,
      producer,
      reason,
    })
  }
  if (producer === LEGACY_POSITION_REDUCER_STOP_PRODUCER &&
      reason !== LEGACY_POSITION_REDUCER_STOP_REASON) {
    throw createStopFactError({
      message: "LPR STOP producer may emit only its canonical blocker reason for the Legacy Position Reducer strategy",
      code: LEGACY_POSITION_REDUCER_TRANSITION_ERROR_CODES.STOP_RAISED_FACT_INVALID,
      producer,
      reason,
    })
  }
  if (producer === "USER_DATA_EVENT_HANDLER" &&
      [LEGACY_POSITION_REDUCER_STOP_REASON, LEGACY_LPR_STOP_REASON].includes(reason)) {
    throw createStopFactError({
      message: "LPR STOP reason has ambiguous producer provenance",
      code: LEGACY_POSITION_REDUCER_TRANSITION_ERROR_CODES.STOP_RAISED_FACT_INVALID,
      producer,
      reason,
    })
  }
  if (producer !== LEGACY_POSITION_REDUCER_STOP_PRODUCER &&
      producer !== "USER_DATA_EVENT_HANDLER") {
    throw createStopFactError({
      message: "Legacy Position Reducer STOP requires its canonical producer",
      code: LEGACY_POSITION_REDUCER_TRANSITION_ERROR_CODES.STOP_RAISED_FACT_INVALID,
      producer,
      reason,
    })
  }
}

export function validateLegacyPositionReducerStopResolution(options) {
  const { raisedFact } = options
  if (raisedFact?.data?.reason === LEGACY_LPR_STOP_REASON &&
      raisedFact.data.producer !== LEGACY_LPR_STOP_PRODUCER &&
      raisedFact.data.producer !== undefined) {
    throw createStopFactError({
      message: "Legacy LPR STOP reason identifier RECOVERY_SELLER_UNEXPECTED_CONDITION has ambiguous producer provenance and cannot be resolved",
      code: LEGACY_POSITION_REDUCER_TRANSITION_ERROR_CODES.STOP_RESOLUTION_PROVENANCE_AMBIGUOUS,
      producer: raisedFact.data.producer,
      reason: raisedFact.data.reason,
      operation: "validateLegacyPositionReducerStopResolution",
    })
  }
  return isLegacyPositionReducerStopBlocker(raisedFact)
}
