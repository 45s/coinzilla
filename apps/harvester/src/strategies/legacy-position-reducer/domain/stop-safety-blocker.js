export const LEGACY_POSITION_REDUCER_STOP_PRODUCER = "LEGACY_POSITION_REDUCER_STOP_WORKFLOW"
export const LEGACY_POSITION_REDUCER_STOP_REASON = "LEGACY_POSITION_REDUCER_UNEXPECTED_CONDITION"

const HISTORICAL_RECOVERY_SELLER_STOP_PRODUCER = "RECOVERY_SELLER_STOP_WORKFLOW"
const HISTORICAL_RECOVERY_SELLER_STOP_REASON = "RECOVERY_SELLER_UNEXPECTED_CONDITION"

export function isLegacyPositionReducerStopBlocker(raisedFact) {
  const data = raisedFact?.data
  const isCanonical = data?.producer === LEGACY_POSITION_REDUCER_STOP_PRODUCER &&
    data.reason === LEGACY_POSITION_REDUCER_STOP_REASON
  const isHistorical = (
    data?.producer === HISTORICAL_RECOVERY_SELLER_STOP_PRODUCER ||
    data?.producer === undefined
  ) && data?.reason === HISTORICAL_RECOVERY_SELLER_STOP_REASON
  return isCanonical || isHistorical
}

export function validateLegacyPositionReducerStopRaised({ producer, reason }) {
  if (
    producer === HISTORICAL_RECOVERY_SELLER_STOP_PRODUCER ||
    (
      (producer === undefined || producer === null) &&
      reason === HISTORICAL_RECOVERY_SELLER_STOP_REASON
    )
  ) {
    throw new TypeError("Historical Recovery Seller STOP producer is read-only; new writes must use the canonical Legacy Position Reducer producer")
  }
  if (producer === LEGACY_POSITION_REDUCER_STOP_PRODUCER &&
      reason !== LEGACY_POSITION_REDUCER_STOP_REASON) {
    throw new TypeError("Legacy Position Reducer STOP producer may emit only its canonical blocker reason")
  }
  if (producer === "USER_DATA_EVENT_HANDLER" &&
      [LEGACY_POSITION_REDUCER_STOP_REASON, HISTORICAL_RECOVERY_SELLER_STOP_REASON].includes(reason)) {
    throw new TypeError("Legacy Position Reducer STOP reason has ambiguous producer provenance")
  }
  if (producer !== LEGACY_POSITION_REDUCER_STOP_PRODUCER &&
      producer !== "USER_DATA_EVENT_HANDLER") {
    throw new TypeError("Legacy Position Reducer STOP requires its canonical producer")
  }
}

export function validateLegacyPositionReducerStopResolution(options) {
  const { raisedFact } = options
  if (raisedFact?.data?.reason === HISTORICAL_RECOVERY_SELLER_STOP_REASON &&
      raisedFact.data.producer !== HISTORICAL_RECOVERY_SELLER_STOP_PRODUCER &&
      raisedFact.data.producer !== undefined) {
    throw new TypeError("Historical Recovery Seller STOP reason has ambiguous producer provenance and cannot be resolved")
  }
  return isLegacyPositionReducerStopBlocker(raisedFact)
}
