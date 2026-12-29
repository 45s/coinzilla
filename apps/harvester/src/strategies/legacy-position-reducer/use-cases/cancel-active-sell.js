import { toResult } from "@coinzilla/utils"
import { StrategyId } from "../../../shared/domain/strategy-ids.js"
import {
  LEGACY_POSITION_REDUCER_TRANSITION_ERROR_CODES,
  LegacyPositionReducerTransitionError,
} from "../domain/transition-error.js"
import { failureResult, withFailure } from "../../../use-cases/recovery-failure.js"

function createSellCancellationDiagnostic({ cancellation }) {
  return {
    ok: cancellation?.ok === true,
    canceled: cancellation?.data?.canceled ?? null,
    deferred: cancellation?.data?.deferred === true,
    errorCodes: cancellation?.errors?.map((error) => error?.code ?? error?.name) ?? [],
  }
}

function createDeferredSellCancellationResult({ order }) {
  const terminalPartialFill = ["CANCELED", "EXPIRED", "REJECTED"].includes(order.status)
  return toResult({
    data: {
      order,
      replacementDeferred: true,
      recoverySellReplanPending: true,
      reevaluate: false,
      waitingForFullFill: order.status === "PARTIALLY_FILLED",
      buyOrderFullyFilled: order.status === "FILLED",
      ...(terminalPartialFill ? { buyOrderTerminal: true } : {}),
    },
  })
}

function createSellCancellationFailure({ cancellation }) {
  return withFailure(cancellation, {
    category: "ORDER_TRANSITION",
    stage: "RS_RECOVERY_SELL_RECALCULATION_CANCELLATION",
    retryable: true,
  })
}

export async function cancelActiveLegacyPositionReducerSell({ dependencies, order, symbol, traceLprOrder } = {}) {
  const ownership = dependencies.state.registry.getOwnership({
    clientOrderId: order.clientOrderId,
    brokerOrderId: order.brokerOrderId,
  })
  dependencies.state.replacementIntents.add(symbol)
  traceLprOrder({
    dependencies,
    stage: "sell_cancel_reconcile.request",
    symbol,
    clientOrderId: order.clientOrderId,
    positionId: ownership?.positionId,
    cycleId: ownership?.cycleId,
  })
  let cancellation
  try {
    cancellation = await dependencies.cancelAndReconcileRecoverySells({
      symbol,
      marketId: order.market.id,
      strategyId: StrategyId.LEGACY_POSITION_REDUCER,
      positionId: ownership?.positionId,
      cycleId: ownership?.cycleId,
    })
  } catch (error) {
    traceLprOrder({
      dependencies,
      stage: "sell_cancel_reconcile.error",
      symbol,
      clientOrderId: order.clientOrderId,
      error: {
        name: error?.name,
        code: error?.code,
      },
    })
    throw error
  }
  traceLprOrder({
    dependencies,
    stage: "sell_cancel_reconcile.result",
    symbol,
    clientOrderId: order.clientOrderId,
    ...createSellCancellationDiagnostic({ cancellation }),
  })
  if (!cancellation?.ok) {
    return createSellCancellationFailure({ cancellation })
  }
  if (cancellation.data?.deferred === true) {
    return createDeferredSellCancellationResult({ order })
  }
  const refreshFailure = await refreshLegacyPositionReducerAccountAfterSellReconciliation({
    dependencies,
    symbol,
    traceLprOrder,
  })
  if (refreshFailure) {
    return refreshFailure
  }
  dependencies.state.replacementIntents.delete(symbol)
  return undefined
}

function createLegacyPositionReducerPostCancellationRefreshFailure({ symbol, cause } = {}) {
  return failureResult({
    error: new LegacyPositionReducerTransitionError({
      message: "Legacy Position Reducer account custody refresh failed after canonical SELL cancellation reconciliation",
      code: LEGACY_POSITION_REDUCER_TRANSITION_ERROR_CODES.SELL_RECONCILIATION_ACCOUNT_REFRESH_FAILED,
      symbol,
      stage: "RS_SELL_RECONCILIATION_ACCOUNT_REFRESH",
      cause,
    }),
    category: "REST_RECONCILIATION",
    stage: "RS_SELL_RECONCILIATION_ACCOUNT_REFRESH",
    retryable: true,
  })
}

async function refreshLegacyPositionReducerAccountAfterSellReconciliation({ dependencies, symbol, traceLprOrder } = {}) {
  if (typeof dependencies.refreshAccountSnapshot !== "function") {
    traceLprOrder({
      dependencies,
      stage: "post_cancel_account_refresh.unavailable",
      symbol,
    })
    return createLegacyPositionReducerPostCancellationRefreshFailure({
      symbol,
      cause: new TypeError("Legacy Position Reducer post-cancellation account refresh is unavailable"),
    })
  }
  try {
    traceLprOrder({
      dependencies,
      stage: "post_cancel_account_refresh.request",
      symbol,
      reason: "LPR_SELL_RECONCILED",
    })
    const refreshResult = await dependencies.refreshAccountSnapshot({
      reason: "LPR_SELL_RECONCILED",
    })
    traceLprOrder({
      dependencies,
      stage: "post_cancel_account_refresh.result",
      symbol,
      ok: refreshResult?.ok === true,
      errorCodes: refreshResult?.errors?.map((error) => error?.code ?? error?.name) ?? [],
    })
    if (refreshResult?.ok === false) {
      return refreshResult
    }
    return undefined
  } catch (cause) {
    traceLprOrder({
      dependencies,
      stage: "post_cancel_account_refresh.error",
      symbol,
      error: {
        name: cause?.name,
        code: cause?.code,
      },
    })
    return createLegacyPositionReducerPostCancellationRefreshFailure({
      symbol,
      cause,
    })
  }
}

