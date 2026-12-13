import { toResult } from "@coinzilla/utils"
import { StrategyId } from "../../../../shared/domain/strategy-ids.js"
import { HARVESTER_EVENT_NAMES } from "../../../../application/events/event-names.js"
import { mapOrderCancelFailedData, mapOrderCancelledData } from "../../../../application/events/lifecycle-event-dtos.js"
import { publishLifecycleEvent } from "../../../../application/events/publish-lifecycle-event.js"
import { logOrderLifecycle } from "../../../../application/logging/order-lifecycle-log.js"

function getConservativeStrategyActiveOrders({ state, marketId, symbol } = {}) {
  return state.registry.getActiveOrders({ marketId })
    .filter((order) => symbol === undefined || order.market?.symbol === symbol)
    .filter((order) => {
      const ownership = state.registry.getOwnership({
        clientOrderId: order.clientOrderId,
      })
      return !ownership || ownership.strategyId === StrategyId.COIN_GRABBER
    })
}

function createOrderCancellationEventPublishers({ eventPublisher, logger, state } = {}) {
  return {
    publishOrderCancelled: ({ order }) => {
      const ownership = state?.registry?.getOwnership?.({
        clientOrderId: order.clientOrderId,
        brokerOrderId: order.brokerOrderId,
        marketId: order.market.id,
      })
      logOrderLifecycle({
        logger,
        order,
        ownership,
        status: "CANCELLED",
      })
      return publishLifecycleEvent({
        eventPublisher,
        eventName: HARVESTER_EVENT_NAMES.ORDER_CANCELLED,
        dataResult: mapOrderCancelledData({
          order,
          ownership,
        }),
      })
    },
    publishOrderCancelFailed: ({ order, outcome, error }) => {
      let lifecycleStatus = "CANCEL_FAILED"
      if (outcome === "NOT_SENT") {
        lifecycleStatus = "CANCEL_NOT_SENT"
      } else if (["UNCONFIRMED", "OUTCOME_UNKNOWN", "UNKNOWN"].includes(outcome)) {
        lifecycleStatus = "CANCEL_UNKNOWN"
      }
      const ownership = state?.registry?.getOwnership?.({
        clientOrderId: order.clientOrderId,
        brokerOrderId: order.brokerOrderId,
        marketId: order.market.id,
      })
      logOrderLifecycle({
        logger,
        order,
        ownership,
        status: lifecycleStatus,
      })
      return publishLifecycleEvent({
        eventPublisher,
        eventName: HARVESTER_EVENT_NAMES.ORDER_CANCEL_FAILED,
        dataResult: mapOrderCancelFailedData({
          order,
          ownership,
          outcome,
          error,
        }),
      })
    },
  }
}

function createMarkCancellationUnknownHandler({ state, pause, publishOrderCancelFailed } = {}) {
  return async ({ symbol, order, reason, error, pauseOnFailure = true } = {}) => {
    const result = state.registry.markCancellationUnknown({ clientOrderId: order.clientOrderId })
    if (!result.ok) {
      const registryError = result.errors?.[0] ?? new Error("Unable to retain an unconfirmed cancellation as UNKNOWN")
      await pause({ symbol,
reason: `${reason  }_REGISTRY_FAILED`,
error: registryError })
      return toResult({ errors: result.errors ?? [registryError] })
    }
    state.registry = result.data.registry
    publishOrderCancelFailed({ order: result.data.order,
outcome: "UNCONFIRMED",
error })
    if (pauseOnFailure) {
      await pause({ symbol,
reason,
error })
    }
    return toResult({ error: error ?? new Error("Broker cancellation outcome is unconfirmed") })
  }
}

function createMarkCancellationNotSentHandler({ pause, publishOrderCancelFailed } = {}) {
  return async ({ symbol, order, reason, error, pauseOnFailure = true } = {}) => {
    publishOrderCancelFailed({ order,
outcome: "NOT_SENT",
error })
    const notSentReason = reason.replace(/_UNCONFIRMED$/, "_NOT_SENT")
    if (pauseOnFailure) {
      await pause({ symbol,
reason: notSentReason,
error })
    }
    return toResult({ error: error ?? new Error("Broker cancellation request was not sent") })
  }
}

function createMarkCancellationFailureHandler({ markCancellationUnknown, markCancellationNotSent } = {}) {
  return async ({
    symbol,
    order,
    reason,
    error,
    cancellationResultOk,
    cancellationOutcome,
    pauseOnFailure = true,
  } = {}) => {
    if (cancellationResultOk === false && cancellationOutcome === "NOT_SENT") {
      return markCancellationNotSent({ symbol,
order,
reason,
error,
pauseOnFailure })
    }
    return markCancellationUnknown({ symbol,
order,
reason,
error,
pauseOnFailure })
  }
}

function createCancellationFailureHandlers({ state, pause, publishOrderCancelFailed } = {}) {
  const markCancellationUnknown = createMarkCancellationUnknownHandler({
    state,
    pause,
    publishOrderCancelFailed,
  })
  const markCancellationNotSent = createMarkCancellationNotSentHandler({
    pause,
    publishOrderCancelFailed,
  })
  return {
    markCancellationUnknown,
    markCancellationNotSent,
    markCancellationFailure: createMarkCancellationFailureHandler({
      markCancellationUnknown,
      markCancellationNotSent,
    }),
  }
}

export { createCancellationFailureHandlers, createOrderCancellationEventPublishers, getConservativeStrategyActiveOrders }