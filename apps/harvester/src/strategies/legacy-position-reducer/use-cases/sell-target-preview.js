import { compareDecimal, subtractDecimal, toResult } from "@coinzilla/utils"
import {
  LEGACY_POSITION_REDUCER_TRANSITION_ERROR_CODES,
  LegacyPositionReducerStopAcknowledgementError,
  LegacyPositionReducerTransitionError,
} from "../domain/transition-error.js"
import { failureResult } from "../../../use-cases/recovery-failure.js"

function hasEligibleLegacyPositionReducerSellDecision({ sellDecision, orderIntent }) {
  return sellDecision?.decision?.outcome === "SUBMIT" && Boolean(orderIntent)
}

function getLegacyPositionReducerSellQuantity({ activeSell }) {
  return activeSell?.originalQuantity?.amount ?? activeSell?.quantity?.amount
}

function getLegacyPositionReducerSellPrice({ activeSell }) {
  return activeSell?.limitPrice?.amount ?? activeSell?.price?.amount
}

function isLegacyPositionReducerSellTargetUnchanged({ activeSell, sellDecision } = {}) {
  const orderIntent = sellDecision?.orderIntent
  if (!hasEligibleLegacyPositionReducerSellDecision({
    sellDecision,
    orderIntent,
  })) {
    return false
  }
  const quantity = getLegacyPositionReducerSellQuantity({ activeSell })
  const price = getLegacyPositionReducerSellPrice({ activeSell })
  if (quantity === undefined || price === undefined ||
      orderIntent.quantity === undefined || orderIntent.price === undefined) {
    return false
  }
  const remainingQuantity = subtractDecimal({
    left: quantity,
    right: activeSell.executedQuantity?.amount ?? "0",
  })
  return compareDecimal({
    left: remainingQuantity,
    right: orderIntent.quantity,
  }) === 0 &&
    compareDecimal({
      left: price,
      right: orderIntent.price,
    }) >= 0 &&
    activeSell.type === orderIntent.type
}

function createLegacyPositionReducerStopFailureResult({ error } = {}) {
  return {
    result: failureResult({
      error,
      category: "ACCOUNTING_INTEGRITY",
      stage: "RS_SELL_TARGET_STOP",
      retryable: false,
    }),
  }
}

function createLegacyPositionReducerStopWorkflowUnavailableResult({ symbol } = {}) {
  return createLegacyPositionReducerStopFailureResult({
    error: new LegacyPositionReducerTransitionError({
      message: "Ineligible Legacy Position Reducer SELL target requires the durable STOP workflow",
      code: "HARVESTER_RS_STOP_WORKFLOW_UNAVAILABLE",
      symbol,
      stage: "RS_SELL_TARGET_STOP",
    }),
  })
}

function createLegacyPositionReducerStopAcknowledgementFailureResult({ stopResult, cause, symbol } = {}) {
  return createLegacyPositionReducerStopFailureResult({
    error: stopResult?.errors?.[0] ?? new LegacyPositionReducerStopAcknowledgementError({
      symbol,
      cause,
    }),
  })
}

function createIneligibleLegacyPositionReducerSellTargetError({ symbol } = {}) {
  return new LegacyPositionReducerTransitionError({
    message: "Legacy Position Reducer refreshed target has no eligible replacement SELL plan",
    code: "HARVESTER_RS_SELL_TARGET_INELIGIBLE",
    symbol,
    stage: "RS_SELL_TARGET_PREVIEW",
  })
}

async function deferIneligibleLegacyPositionReducerSellTarget({
  dependencies,
  activeSell,
  order,
} = {}) {
  const symbol = order?.market?.symbol
  const error = createIneligibleLegacyPositionReducerSellTargetError({ symbol })
  if (typeof dependencies.latchLegacyPositionReducerStop !== "function") {
    return createLegacyPositionReducerStopWorkflowUnavailableResult({ symbol })
  }
  let stopResult
  try {
    stopResult = await dependencies.latchLegacyPositionReducerStop({
      order: activeSell,
      reason: "SELL_TARGET_NOT_ELIGIBLE",
      error,
    })
  } catch (stopError) {
    return createLegacyPositionReducerStopFailureResult({ error: stopError })
  }
  if (stopResult?.ok !== true || stopResult.data?.durable !== true) {
    return createLegacyPositionReducerStopAcknowledgementFailureResult({
      stopResult,
      cause: error,
      symbol,
    })
  }
  return {
    result: toResult({
      data: {
        order,
        legacyPositionReducerOrder: true,
        recoverySellReplanPending: true,
        replacementDeferred: true,
        waitingForFullFill: order.status !== "FILLED",
        accountSnapshotRefreshed: true,
        reevaluate: false,
        reasonCode: "RECOVERY_SELL_TARGET_NOT_ELIGIBLE",
      },
    }),
  }
}

function createLegacyPositionReducerSellPlanPreviewFailure({ symbol, message, code, cause, retryable }) {
  return failureResult({
    error: new LegacyPositionReducerTransitionError({
      message,
      code,
      symbol,
      stage: "RS_SELL_TARGET_PREVIEW",
      cause,
    }),
    category: "REST_RECONCILIATION",
    stage: "RS_SELL_TARGET_PREVIEW",
    retryable,
  })
}

function hasSellPlanPreviewDependencies({ dependencies }) {
  return typeof dependencies.refreshAccountSnapshot === "function" &&
    typeof dependencies.getLegacyPositionReducerSellPlan === "function"
}

async function refreshSellPlanPreviewAccount({ dependencies, symbol, traceLprOrder }) {
  traceLprOrder({
    dependencies,
    stage: "account_refresh.request",
    symbol,
    reason: "LPR_BUY_FILL",
  })
  const result = await dependencies.refreshAccountSnapshot({
    reason: "LPR_BUY_FILL",
  })
  traceLprOrder({
    dependencies,
    stage: "account_refresh.result",
    symbol,
    ok: result?.ok === true,
    errorCodes: result?.errors?.map((error) => error?.code ?? error?.name) ?? [],
  })
  return result
}

async function evaluateSellPlanPreview({ dependencies, state, symbol, traceLprOrder }) {
  traceLprOrder({
    dependencies,
    stage: "sell_plan.request",
    symbol,
  })
  const result = await dependencies.getLegacyPositionReducerSellPlan({
    state,
    symbol,
  })
  traceLprOrder({
    dependencies,
    stage: "sell_plan.result",
    symbol,
    ok: result?.ok === true,
    decision: result?.data?.sellDecision?.decision ?? null,
    plan: result?.data?.sellDecision?.orderIntent ?? null,
    errorCodes: result?.errors?.map((error) => error?.code ?? error?.name) ?? [],
  })
  return result
}

async function getLegacyPositionReducerSellPlanForPreview({ dependencies, state, symbol, traceLprOrder } = {}) {
  if (!hasSellPlanPreviewDependencies({ dependencies })) {
    traceLprOrder({
      dependencies,
      stage: "sell_plan.unavailable",
      symbol,
      hasAccountRefresh: typeof dependencies.refreshAccountSnapshot === "function",
      hasSellPlanner: typeof dependencies.getLegacyPositionReducerSellPlan === "function",
    })
    return createLegacyPositionReducerSellPlanPreviewFailure({
      symbol,
      message: "Legacy Position Reducer SELL-target preview requires account refresh and runtime planning",
      code: "HARVESTER_RS_SELL_TARGET_PREVIEW_UNAVAILABLE",
      retryable: false,
    })
  }
  try {
    const refreshResult = await refreshSellPlanPreviewAccount({
      dependencies,
      symbol,
      traceLprOrder,
    })
    if (refreshResult?.ok === false) {
      return refreshResult
    }
    const sellPlanResult = await evaluateSellPlanPreview({
      dependencies,
      state,
      symbol,
      traceLprOrder,
    })
    if (sellPlanResult?.ok === true || sellPlanResult) {
      return sellPlanResult
    }
    return createLegacyPositionReducerSellPlanPreviewFailure({
      symbol,
      message: "Legacy Position Reducer sell-target preview failed",
      code: "HARVESTER_RS_SELL_TARGET_PREVIEW_FAILED",
      retryable: true,
    })
  } catch (cause) {
    traceLprOrder({
      dependencies,
      stage: "sell_plan.error",
      symbol,
      error: {
        name: cause?.name,
        code: cause?.code,
      },
    })
    return createLegacyPositionReducerSellPlanPreviewFailure({
      symbol,
      message: "Legacy Position Reducer sell-target preview threw before a replacement decision was produced",
      code: "HARVESTER_RS_SELL_TARGET_PREVIEW_FAILED",
      cause,
      retryable: true,
    })
  }
}

export async function getLegacyPositionReducerSellTargetPreview({
  dependencies,
  activeSell,
  order,
  state,
  symbol,
  traceLprOrder,
} = {}) {
  const sellPlanResult = await getLegacyPositionReducerSellPlanForPreview({
    dependencies,
    state,
    symbol,
    traceLprOrder,
  })
  if (sellPlanResult?.ok !== true) {
    return { result: sellPlanResult }
  }
  const sellDecision = sellPlanResult.data?.sellDecision
  if (!hasEligibleLegacyPositionReducerSellDecision({
    sellDecision,
    orderIntent: sellDecision?.orderIntent,
  })) {
    return deferIneligibleLegacyPositionReducerSellTarget({
      dependencies,
      activeSell,
      order,
    })
  }
  return {
    accountSnapshotRefreshed: true,
    unchanged: isLegacyPositionReducerSellTargetUnchanged({
      activeSell,
      sellDecision,
    }),
    orderIntent: sellDecision.orderIntent,
  }
}

