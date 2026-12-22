import { toResult } from "@coinzilla/utils"
import { StrategyId } from "../../../shared/domain/strategy-ids.js"

function findDefiniteFilterRejection({ errors, outcome } = {}) {
  if (outcome !== "REJECTED") {
    return undefined
  }
  return errors.find((error) =>
    error?.code === "DEFINITE_EXCHANGE_FILTER_REJECTED" &&
    error?.outcomeUnknown !== true)
}

function hasConfirmedSellCleanup({ order, cleanup } = {}) {
  const result = cleanup?.data ?? cleanup
  return order?.side === "SELL" &&
    result?.removed === true &&
    result?.released === true
}

/**
 * Strategy-owned interpretation of a definite filter rejection after the LPR
 * pending SELL was durably removed and its reservation was released.
 */
export function createLegacyPositionReducerSubmissionRejectionHandler() {
  return ({
    order,
    errors,
    outcome,
    failureHandlingResult,
    ownership,
  } = {}) => {
    if (ownership?.strategyId !== StrategyId.LEGACY_POSITION_REDUCER) {
      return undefined
    }
    const rejection = findDefiniteFilterRejection({
      errors,
      outcome,
    })
    if (!rejection || !hasConfirmedSellCleanup({
      order,
      cleanup: failureHandlingResult,
    })) {
      return undefined
    }
    return toResult({
      data: {
        submitted: false,
        rejected: true,
        reasonCode: "DEFINITE_EXCHANGE_FILTER_REJECTED",
        errorMessage: rejection.message,
        clientOrderId: order.clientOrderId,
      },
    })
  }
}
