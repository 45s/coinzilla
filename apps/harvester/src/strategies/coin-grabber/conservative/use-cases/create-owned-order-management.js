import { toResult } from "@coinzilla/utils"
import { makeCollectOwnedOrderSnapshots } from "../../../../use-cases/collect-owned-order-snapshots.js"
import {
  applyOwnedOrderSnapshots,
  reconcileOwnedOrderFills as reconcileOwnedOrderFillsTransition,
  reconcileOwnedOrdersTransition,
} from "../../../../use-cases/reconcile-owned-orders.js"
import { createConservativeOwnedBuyCancellationWorkflow } from "./create-owned-buy-cancellation-workflow.js"

function createOwnedOrderSnapshotHandlers({
  state,
  broker,
  processExecutionFillTransition,
  processUserDataEventTransition,
  pause,
} = {}) {
  const collectOwnedOrderSnapshots = makeCollectOwnedOrderSnapshots({
    broker,
    journalFillsById: state.journalFillsById,
  })
  const applyOwnedOrderSnapshotsTransition = (options = {}) => applyOwnedOrderSnapshots({
    context: {
      state,
      processExecutionFillTransition,
      processUserDataEventTransition,
      pause,
      affectedSymbol: undefined,
    },
    ...options,
  })
  const reconcileOwnedOrderFills = (options = {}) => reconcileOwnedOrderFillsTransition({
    context: {
      state,
      collectOwnedOrderSnapshots,
      processExecutionFillTransition,
      pause,
    },
    ...options,
  })
  return {
    collectOwnedOrderSnapshots,
    applyOwnedOrderSnapshotsTransition,
    reconcileOwnedOrderFills,
  }
}

function createOwnedOrderCancellationHandlers({
  state, broker, eventPublisher, processExecutionFillTransition, pause, ensureCancellationEligible,
  publishDurableIntent, cancelOrderWithOperationalState, markCancellationUnknown,
  markCancellationFailure, publishOrderCancelled, publishOrderCancelFailed, runTransition,
} = {}) {
  const cancellationContext = {
    state,
    eventPublisher,
    ensureCancellationEligible,
    publishDurableIntent,
    cancelOrderWithOperationalState,
    markCancellationUnknown,
    markCancellationFailure,
    broker,
    pause,
    processExecutionFillTransition,
    publishOrderCancelled,
    publishOrderCancelFailed,
  }
  const cancelOwnedBuyOrdersTransition = createConservativeOwnedBuyCancellationWorkflow({
    context: cancellationContext,
  })
  const cancelOwnedBuyOrdersWithinTransition = async (options = {}) => {
    const scope = options.symbol ?? "*"
    const alreadyInProgress = scope === "*"
      ? state.ownedBuyCancellationInProgress.size > 0
      : state.ownedBuyCancellationInProgress.has("*") ||
        state.ownedBuyCancellationInProgress.has(scope)
    if (alreadyInProgress) {
      return toResult({
        data: {
          canceled: 0,
          reconciled: 0,
          skipped: true,
          reason: "CANCELLATION_ALREADY_IN_PROGRESS",
        },
      })
    }
    state.ownedBuyCancellationInProgress.add(scope)
    try {
      return await cancelOwnedBuyOrdersTransition(options)
    } finally {
      state.ownedBuyCancellationInProgress.delete(scope)
    }
  }
  const cancelOwnedBuyOrders = (options = {}) => runTransition({
    task: () => cancelOwnedBuyOrdersWithinTransition(options),
  })
  return {
    cancelOwnedBuyOrdersWithinTransition,
    cancelOwnedBuyOrders,
    cancelOwnedBuyOrdersForShutdown: (options = {}) => cancelOwnedBuyOrders(options),
    cancelOwnedBuyOrdersForSafetyHalt: () => cancelOwnedBuyOrders({
      reason: "ACCOUNT_INTEGRITY_FAILURE",
    }),
  }
}

function createOwnedOrderReconciliationHandler({
  state,
  broker,
  runTransition,
  pause,
  collectOwnedOrderSnapshots,
  applyOwnedOrderSnapshotsTransition,
} = {}) {
  return (options = {}) => reconcileOwnedOrdersTransition({
    context: {
      state,
      broker,
      runTransition,
      pause,
      collectOwnedOrderSnapshots,
      applyOwnedOrderSnapshotsTransition,
    },
    options,
  })
}

function createOwnedOrderManagementHandlers(options = {}) {
  const snapshotHandlers = createOwnedOrderSnapshotHandlers(options)
  const cancellationHandlers = createOwnedOrderCancellationHandlers(options)
  const reconcileOwnedOrders = createOwnedOrderReconciliationHandler({
    ...options,
    ...snapshotHandlers,
  })
  return {
    ...snapshotHandlers,
    ...cancellationHandlers,
    reconcileOwnedOrders,
  }
}

export { createOwnedOrderManagementHandlers }