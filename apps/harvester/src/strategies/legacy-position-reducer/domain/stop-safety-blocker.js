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

export function validateLegacyPositionReducerStopRaised({ producer, reason }) {
  if (
    producer === LEGACY_LPR_STOP_PRODUCER ||
    (
      (producer === undefined || producer === null) &&
      reason === LEGACY_LPR_STOP_REASON
    )
  ) {
    throw new TypeError("Historical LPR compatibility producer identifier RECOVERY_SELLER_STOP_WORKFLOW is read-only; new writes must use LEGACY_POSITION_REDUCER_STOP_WORKFLOW")
  }
  if (producer === LEGACY_POSITION_REDUCER_STOP_PRODUCER &&
      reason !== LEGACY_POSITION_REDUCER_STOP_REASON) {
    throw new TypeError("LPR STOP producer may emit only its canonical blocker reason for the Legacy Position Reducer strategy")
  }
  if (producer === "USER_DATA_EVENT_HANDLER" &&
      [LEGACY_POSITION_REDUCER_STOP_REASON, LEGACY_LPR_STOP_REASON].includes(reason)) {
    throw new TypeError("LPR STOP reason has ambiguous producer provenance")
  }
  if (producer !== LEGACY_POSITION_REDUCER_STOP_PRODUCER &&
      producer !== "USER_DATA_EVENT_HANDLER") {
    throw new TypeError("Legacy Position Reducer STOP requires its canonical producer")
  }
}

export function validateLegacyPositionReducerStopResolution(options) {
  const { raisedFact } = options
  if (raisedFact?.data?.reason === LEGACY_LPR_STOP_REASON &&
      raisedFact.data.producer !== LEGACY_LPR_STOP_PRODUCER &&
      raisedFact.data.producer !== undefined) {
    throw new TypeError("Legacy LPR STOP reason identifier RECOVERY_SELLER_UNEXPECTED_CONDITION has ambiguous producer provenance and cannot be resolved")
  }
  return isLegacyPositionReducerStopBlocker(raisedFact)
}
