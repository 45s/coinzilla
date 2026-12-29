import { CanonicalOrder } from "@coinzilla/entities"
import { ensure } from "@coinzilla/utils"
import { StrategyId } from "../../../shared/domain/strategy-ids.js"
import { LEGACY_POSITION_REDUCER_TRANSITION_ERROR_CODES } from "../domain/transition-error.js"

function getLegacyPositionReducerPurposeForSide({ side } = {}) {
  if (side === "BUY") {return "RECOVERY_BUY"}
  if (side === "SELL") {return "RECOVERY_SELL"}
  return undefined
}

function validateLegacyPositionReducerExecutionOwnership({ order, ownership } = {}) {
  ensure.object({
    value: ownership,
    name: "ownership",
    errMsg: "Legacy Position Reducer submission requires matching LPR strategy, Position, purpose and cycle ownership",
  })
  if (!(order instanceof CanonicalOrder) || order.status !== "PENDING") {
    throw new TypeError("Legacy Position Reducer pending submission requires a PENDING CanonicalOrder")
  }
  const expectedPurpose = getLegacyPositionReducerPurposeForSide({ side: order.side })
  if (ownership.strategyId !== StrategyId.LEGACY_POSITION_REDUCER ||
      ownership.purpose !== expectedPurpose) {
    throw new Error("Legacy Position Reducer submission requires matching LPR strategy, Position, purpose and cycle ownership")
  }
  ensure.nonEmptyString({
    value: ownership.positionId,
    name: "ownership.positionId",
    errMsg: "Legacy Position Reducer submission requires matching LPR strategy, Position, purpose and cycle ownership",
  })
  ensure.nonEmptyString({
    value: ownership.cycleId,
    name: "ownership.cycleId",
    errMsg: "Legacy Position Reducer submission requires matching LPR strategy, Position, purpose and cycle ownership",
  })
  return ownership
}

function resolveRegisteredLegacyPositionReducerOrderOwnership({ registry, order } = {}) {
  const registeredOrder = registry.getOrder({ clientOrderId: order.clientOrderId })
  const ownership = registry.getOwnership({ clientOrderId: order.clientOrderId })
  const expectedPurpose = getLegacyPositionReducerPurposeForSide({ side: registeredOrder?.side })
  if (!registeredOrder ||
      !ownership ||
      ownership.strategyId !== StrategyId.LEGACY_POSITION_REDUCER ||
      ownership.purpose !== expectedPurpose) {
    throw new Error("Legacy Position Reducer execution callback requires a registered LPR-owned order")
  }
  ensure.nonEmptyString({
    value: ownership.positionId,
    name: "ownership.positionId",
    errMsg: "Legacy Position Reducer execution callback requires a registered LPR-owned order",
  })
  ensure.nonEmptyString({
    value: ownership.cycleId,
    name: "ownership.cycleId",
    errMsg: "Legacy Position Reducer execution callback requires a registered LPR-owned order",
  })
  return ownership
}

export function createLegacyPositionReducerPendingOrderCallback({ state } = {}) {
  return ({ order, ownership } = {}) => {
    validateLegacyPositionReducerExecutionOwnership({
      order,
      ownership,
    })
    const result = state.orderRegistry.registerPending({
      order,
      ownership,
    })
    state.orderRegistry = result.registry
    return result
  }
}

export function createLegacyPositionReducerAcknowledgedOrderCallback({ state } = {}) {
  return ({ order } = {}) => {
    const ownership = resolveRegisteredLegacyPositionReducerOrderOwnership({
      registry: state.orderRegistry,
      order,
    })
    const result = state.orderRegistry.attachAcknowledgedBrokerOrderId({ order })
    state.orderRegistry = result.registry
    return Object.freeze({
      ...result,
      ownership,
    })
  }
}

function isDefiniteLprSellFilterRejection({ order, errors } = {}) {
  const [submissionError] = errors ?? []
  return order?.side === "SELL" &&
    errors?.length === 1 &&
    [
      "DEFINITE_EXCHANGE_FILTER_REJECTED",
      LEGACY_POSITION_REDUCER_TRANSITION_ERROR_CODES.SUBMISSION_DEFERRED_BEFORE_BROKER,
    ].includes(submissionError?.code) &&
    submissionError?.outcomeUnknown !== true
}

export function createLegacyPositionReducerSubmissionFailureCallback({
  state,
  rejectPendingSellSubmission,
} = {}) {
  return ({ order, outcome, errors } = {}) => {
    const ownership = resolveRegisteredLegacyPositionReducerOrderOwnership({
      registry: state.orderRegistry,
      order,
    })
    if (outcome === "REJECTED" && isDefiniteLprSellFilterRejection({
      order,
      errors,
    })) {
      if (typeof rejectPendingSellSubmission !== "function") {
        throw new TypeError("Legacy Position Reducer definite SELL rejection requires the serialized reservation-release operation")
      }
      return Promise.resolve(rejectPendingSellSubmission({
        order,
        ownership,
      })).then((result) => {
        if (result?.ok !== true) {
          throw result?.errors?.[0] ??
            new Error("Legacy Position Reducer definite SELL rejection could not release its exact reservation")
        }
        if (result.data?.removed !== true || result.data?.released !== true) {
          throw new Error("Legacy Position Reducer definite SELL rejection cleanup did not confirm exact pending-order removal and reservation release")
        }
        return Object.freeze({
          ...result.data,
          ownership,
        })
      })
    }
    if (outcome === "REJECTED" && order.side !== "SELL") {
      const result = state.orderRegistry.removePending({ clientOrderId: order.clientOrderId })
      if (!result.removed) {
        throw new Error("Legacy Position Reducer rejected submission was not a removable pending order")
      }
      state.orderRegistry = result.registry
      return Object.freeze({
        ...result,
        ownership,
      })
    }
    const result = state.orderRegistry.markUnknown({ clientOrderId: order.clientOrderId })
    if (!result.ok) {
      throw result.errors[0] ?? new Error("Unable to retain uncertain Legacy Position Reducer submission as UNKNOWN")
    }
    state.orderRegistry = result.data.registry
    return Object.freeze({
      ...result.data,
      ownership,
    })
  }
}

export function createLegacyPositionReducerSubmissionDeferredCallback({ state } = {}) {
  return ({ order, registered } = {}) => {
    if (!registered) {
      return Object.freeze({ removed: false })
    }
    resolveRegisteredLegacyPositionReducerOrderOwnership({
      registry: state.orderRegistry,
      order,
    })
    const result = state.orderRegistry.removePending({ clientOrderId: order.clientOrderId })
    if (!result.removed) {
      throw new Error("Legacy Position Reducer deferral did not resolve a registered pending order")
    }
    state.orderRegistry = result.registry
    return result
  }
}

export function createLegacyPositionReducerExecutionCallbacks({
  state,
  rejectPendingSellSubmission,
} = {}) {
  return Object.freeze({
    onPendingOrder: createLegacyPositionReducerPendingOrderCallback({ state }),
    onAcknowledgedOrder: createLegacyPositionReducerAcknowledgedOrderCallback({ state }),
    onSubmissionFailure: createLegacyPositionReducerSubmissionFailureCallback({
      state,
      rejectPendingSellSubmission,
    }),
    onSubmissionDeferred: createLegacyPositionReducerSubmissionDeferredCallback({ state }),
  })
}

