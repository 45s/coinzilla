import { compareDecimal, subtractDecimal, toResult } from "@coinzilla/utils"
import { emitSafeOrderDiagnostic } from "../../../application/logging/emit-safe-order-diagnostic.js"
import { StrategyId } from "../../../shared/domain/strategy-ids.js"

import {
  LEGACY_POSITION_REDUCER_TRANSITION_ERROR_CODES,
  LegacyPositionReducerStopAcknowledgementError,
  LegacyPositionReducerTransitionError,
} from "../domain/transition-error.js"

import { failureResult, withFailure } from "../../../use-cases/recovery-failure.js"
import {
  deferLegacyPositionReducerBuyReconciliation,
  isTerminalLegacyPositionReducerOrderStatus,
  validateSingleActiveLegacyPositionReducerSell,
} from "./create-unknown-sell-reconciliation-workflow.js"

function traceLprOrder({ dependencies, stage, ...details } = {}) {
  if (dependencies.debugLprSellOrder === true) {
    emitSafeOrderDiagnostic({
      logger: dependencies.logger,
      record: {
        ...details,
        message: `LPR_ORDER_TRACE repricing.${stage}`,
      },
    })
  }
}

/**
 * Legacy Position Reducer BUY-fill to SELL-repricing workflow.
 * The module owns account refresh, target comparison, durable STOP handling,
 * exact SELL cancellation, and deferred re-evaluation for a confirmed BUY fill.
 */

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

async function cancelActiveLegacyPositionReducerSell({ dependencies, order, symbol } = {}) {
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

async function refreshLegacyPositionReducerAccountAfterSellReconciliation({ dependencies, symbol } = {}) {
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
      reason: "RECOVERY_SELLER_SELL_RECONCILED",
    })
    const refreshResult = await dependencies.refreshAccountSnapshot({
      reason: "RECOVERY_SELLER_SELL_RECONCILED",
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

function scheduleLegacyPositionReducerSellRecalculation({
  order,
  accountSnapshotRefreshed = false,
} = {}) {
  return toResult({
    data: {
      order,
      reevaluate: true,
      recoverySellRecalculationScheduled: true,
      ...(accountSnapshotRefreshed ? { accountSnapshotRefreshed: true } : {}),
    },
  })
}

function deferLegacyPositionReducerBuyFillDuringShutdown({
  state,
  symbol,
  order,
  terminalPartialFill = false,
} = {}) {
  state.shutdownRecoveryReplanSymbols.add(symbol)
  return toResult({
    data: {
      order,
      legacyPositionReducerOrder: true,
      waitingForFullFill: order.status === "PARTIALLY_FILLED",
      buyOrderFullyFilled: order.status === "FILLED",
      ...(terminalPartialFill ? { buyOrderTerminal: true } : {}),
      shutdown: true,
      recoverySellReplanPending: true,
    },
  })
}

function createTerminalPartialBuyStopFailure({ symbol, stage, cause, code, message }) {
  return failureResult({
    error: new LegacyPositionReducerTransitionError({
      message,
      code,
      symbol,
      stage,
      cause,
    }),
    category: "ACCOUNTING_INTEGRITY",
    stage,
    retryable: false,
  })
}

async function requestDurableLegacyPositionReducerStop({ dependencies, order, transitionError }) {
  try {
    return await dependencies.latchLegacyPositionReducerStop({
      order,
      reason: "BUY_TERMINAL_PARTIAL_FILL",
      error: transitionError,
    })
  } catch (cause) {
    return {
      ok: false,
      errors: [cause],
    }
  }
}

async function recordLegacyPositionReducerPartialBuyTerminalSafety({
  dependencies,
  state,
  order,
  symbol,
  shutdown,
} = {}) {
  if (shutdown) {
    state.shutdownRecoveryReplanSymbols.add(symbol)
    return undefined
  }
  const transitionError = new LegacyPositionReducerTransitionError({
    message: "Legacy Position Reducer BUY ended before full fill; stop new BUY admission while preserving confirmed inventory",
    code: LEGACY_POSITION_REDUCER_TRANSITION_ERROR_CODES.BUY_TERMINAL_PARTIAL_FILL,
    symbol,
    stage: "RS_PARTIALLY_FILLED_BUY_TERMINAL",
  })
  const stage = "RS_PARTIALLY_FILLED_BUY_TERMINAL_STOP"
  if (typeof dependencies.latchLegacyPositionReducerStop !== "function") {
    return createTerminalPartialBuyStopFailure({
      symbol,
      stage,
      cause: transitionError,
      code: LEGACY_POSITION_REDUCER_TRANSITION_ERROR_CODES.STOP_WORKFLOW_UNAVAILABLE,
      message: "Terminal partial Legacy Position Reducer BUY requires the durable STOP workflow",
    })
  }
  const stopResult = await requestDurableLegacyPositionReducerStop({
    dependencies,
    order,
    transitionError,
  })
  if (stopResult?.ok !== true || stopResult.data?.durable !== true) {
    return createTerminalPartialBuyStopFailure({
      symbol,
      stage,
      cause: stopResult?.errors?.[0] ?? transitionError,
      code: LEGACY_POSITION_REDUCER_TRANSITION_ERROR_CODES.STOP_ACKNOWLEDGEMENT_NOT_DURABLE,
      message: "Terminal partial Legacy Position Reducer BUY STOP was not durably acknowledged",
    })
  }
  return undefined
}

/**
 * Latch the buy-admission STOP and re-evaluate SELL coverage when a partially filled BUY terminates.
 *
 * @param {object} options
 * @param {object} options.dependencies - Runtime state, durable Legacy Position Reducer STOP and repricing ports.
 * @param {object} options.order - Terminal partially filled BUY order.
 * @param {string} options.symbol - Affected market symbol.
 * @param {boolean} [options.recoveryMode] - Whether reconciliation is running in recovery mode.
 * @returns {Promise<object|null>} A transition result when the terminal partial BUY is handled; otherwise null.
 */
export async function handlePartiallyFilledLegacyPositionReducerBuyTerminal({
  dependencies,
  order,
  symbol,
  recoveryMode,
} = {}) {
  const terminalNonFilledBuy = order.side === "BUY" &&
    ["CANCELED", "EXPIRED", "REJECTED"].includes(order.status)
  const hasExecutedQuantity = compareDecimal({
    left: order.executedQuantity.amount,
    right: "0",
  }) > 0
  if (!terminalNonFilledBuy || !hasExecutedQuantity) {
    return null
  }
  const { state, isStopping } = dependencies
  if (recoveryMode === true) {
    return deferLegacyPositionReducerBuyReconciliation({
      state,
      order,
      symbol,
    })
  }
  const shutdown = isStopping?.() === true
  const stopFailure = await recordLegacyPositionReducerPartialBuyTerminalSafety({
    dependencies,
    state,
    order,
    symbol,
    shutdown,
  })
  if (stopFailure) {
    return stopFailure
  }
  return handleLegacyPositionReducerBuyFill({
    dependencies,
    order,
    symbol,
    allowTerminalPartialFill: true,
  })
}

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

function normalizeLegacyPositionReducerDependencies(dependencies = {}) {
  return {
    ...dependencies,
    getLegacyPositionReducerSellPlan: dependencies.getLegacyPositionReducerSellPlan,
    latchLegacyPositionReducerStop: dependencies.latchLegacyPositionReducerStop,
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

async function refreshSellPlanPreviewAccount({ dependencies, symbol }) {
  traceLprOrder({
    dependencies,
    stage: "account_refresh.request",
    symbol,
    reason: "RECOVERY_SELLER_BUY_FILL",
  })
  const result = await dependencies.refreshAccountSnapshot({
    reason: "RECOVERY_SELLER_BUY_FILL",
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

async function evaluateSellPlanPreview({ dependencies, state, symbol }) {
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

async function getLegacyPositionReducerSellPlanForPreview({ dependencies, state, symbol } = {}) {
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
    })
    if (refreshResult?.ok === false) {
      return refreshResult
    }
    const sellPlanResult = await evaluateSellPlanPreview({
      dependencies,
      state,
      symbol,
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

async function getLegacyPositionReducerSellTargetPreview({
  dependencies,
  activeSell,
  order,
  state,
  symbol,
} = {}) {
  const sellPlanResult = await getLegacyPositionReducerSellPlanForPreview({
    dependencies,
    state,
    symbol,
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

async function reconcileActiveLegacyPositionReducerSellForBuyFill({
  dependencies,
  activeSell,
  order,
  state,
  symbol,
} = {}) {
  const preview = await getLegacyPositionReducerSellTargetPreview({
    dependencies,
    activeSell,
    order,
    state,
    symbol,
  })
  if (preview.result) {
    return { result: preview.result }
  }
  if (preview.unchanged === true) {
    return {
      result: toResult({
        data: {
          order,
          legacyPositionReducerOrder: true,
          recoverySellUnchanged: true,
          accountSnapshotRefreshed: preview.accountSnapshotRefreshed,
          reevaluate: false,
          reasonCode: "RECOVERY_SELL_TARGET_UNCHANGED",
        },
      }),
    }
  }
  const cancellation = await cancelActiveLegacyPositionReducerSell({
    dependencies,
    order,
    symbol,
    accountSnapshotRefreshed: preview.accountSnapshotRefreshed,
  })
  return {
    result: cancellation,
    accountSnapshotRefreshed: preview.accountSnapshotRefreshed === true,
  }
}

/**
 * Re-evaluate the Position's sole recovery SELL after a confirmed BUY fill.
 *
 * @param {object} options
 * @param {object} options.dependencies - Account refresh, planning, cancellation and runtime-state ports.
 * @param {object} options.order - Confirmed partially or fully filled BUY order.
 * @param {string} options.symbol - Affected market symbol.
 * @param {boolean} [options.allowTerminalPartialFill] - Permit terminal partial BUY states after durable STOP handling.
 * @returns {Promise<object|null>} A transition result when the BUY fill changes or defers SELL evaluation; otherwise null.
 */
function classifyLegacyPositionReducerBuyFill({ order, allowTerminalPartialFill }) {
  const terminalStatuses = ["CANCELED", "EXPIRED", "REJECTED"]
  const acceptedStatuses = allowTerminalPartialFill
    ? ["PARTIALLY_FILLED", "FILLED", ...terminalStatuses]
    : ["PARTIALLY_FILLED", "FILLED"]
  return {
    eligible: order.side === "BUY" &&
      acceptedStatuses.includes(order.status) &&
      compareDecimal({
        left: order.executedQuantity?.amount ?? "0",
        right: "0",
      }) > 0,
    terminalPartialFill: allowTerminalPartialFill && terminalStatuses.includes(order.status),
  }
}

async function reconcileExistingLegacyPositionReducerSellForBuyFill({
  dependencies,
  activeSells,
  order,
  state,
  symbol,
}) {
  if (activeSells.length !== 1) {
    return {
      accountSnapshotRefreshed: false,
    }
  }
  const activeSellTransition = await reconcileActiveLegacyPositionReducerSellForBuyFill({
    dependencies,
    activeSell: activeSells[0],
    order,
    state,
    symbol,
  })
  if (activeSellTransition.result) {
    return {
      result: activeSellTransition.result,
    }
  }
  return {
    accountSnapshotRefreshed: activeSellTransition.accountSnapshotRefreshed === true,
  }
}

function createLegacyPositionReducerBuyFillResult({ order, accountSnapshotRefreshed, terminalPartialFill }) {
  return toResult({
    data: {
      ...scheduleLegacyPositionReducerSellRecalculation({
        order,
        accountSnapshotRefreshed,
      }).data,
      legacyPositionReducerOrder: true,
      waitingForFullFill: order.status === "PARTIALLY_FILLED",
      buyOrderFullyFilled: order.status === "FILLED",
      ...(terminalPartialFill ? { buyOrderTerminal: true } : {}),
    },
  })
}

function classifyAndTraceLegacyPositionReducerBuyFill({
  dependencies,
  order,
  symbol,
  allowTerminalPartialFill,
}) {
  const classification = classifyLegacyPositionReducerBuyFill({
    order,
    allowTerminalPartialFill,
  })
  traceLprOrder({
    dependencies,
    stage: "buy_fill.classified",
    symbol,
    order,
    classification,
  })
  return classification
}

async function deferBuyFillForShutdown({
  dependencies,
  order,
  symbol,
  terminalPartialFill,
}) {
  if (dependencies.isStopping?.() !== true) {
    return null
  }
  traceLprOrder({
    dependencies,
    stage: "buy_fill.deferred_shutdown",
    symbol,
    order,
  })
  return deferLegacyPositionReducerBuyFillDuringShutdown({
    state: dependencies.state,
    symbol,
    order,
    terminalPartialFill,
  })
}

async function validateActiveSellForBuyFill({ dependencies, order, symbol }) {
  traceLprOrder({
    dependencies,
    stage: "active_sell_validation.request",
    symbol,
    order,
  })
  try {
    return await validateSingleActiveLegacyPositionReducerSell({
      dependencies,
      order,
      symbol,
    })
  } catch (error) {
    traceLprOrder({
      dependencies,
      stage: "active_sell_validation.error",
      symbol,
      order,
      error: {
        name: error?.name,
        code: error?.code,
      },
    })
    throw error
  }
}

async function reconcileExistingSellForBuyFill({ dependencies, order, symbol, activeSellCheck }) {
  try {
    const transition = await reconcileExistingLegacyPositionReducerSellForBuyFill({
      dependencies,
      activeSells: activeSellCheck.activeSells,
      order,
      state: dependencies.state,
      symbol,
    })
    return transition.result
      ? { result: transition.result }
      : { accountSnapshotRefreshed: transition.accountSnapshotRefreshed === true }
  } catch (error) {
    traceLprOrder({
      dependencies,
      stage: "active_sell_reconciliation.error",
      symbol,
      order,
      error: {
        name: error?.name,
        code: error?.code,
      },
    })
    throw error
  }
}

async function reconcileBuyFillActiveSell({ dependencies, order, symbol }) {
  const activeSellCheck = await validateActiveSellForBuyFill({
    dependencies,
    order,
    symbol,
  })
  traceLprOrder({
    dependencies,
    stage: "active_sell_validation.result",
    symbol,
    order,
    activeSellCount: activeSellCheck.activeSells?.length ?? 0,
    failed: Boolean(activeSellCheck.result),
  })
  if (activeSellCheck.result) {
    return activeSellCheck
  }
  return reconcileExistingSellForBuyFill({
    dependencies,
    order,
    symbol,
    activeSellCheck,
  })
}

function createBuyFillRecalculationResult({
  dependencies,
  order,
  symbol,
  classification,
  activeSellTransition,
}) {
  const result = createLegacyPositionReducerBuyFillResult({
    order,
    accountSnapshotRefreshed: activeSellTransition.accountSnapshotRefreshed,
    terminalPartialFill: classification.terminalPartialFill,
  })
  traceLprOrder({
    dependencies,
    stage: "buy_fill.recalculation_scheduled",
    symbol,
    order,
    accountSnapshotRefreshed: activeSellTransition.accountSnapshotRefreshed,
    result: {
      ok: result?.ok === true,
      deferred: result?.data?.deferred === true,
    },
  })
  return result
}

export async function handleLegacyPositionReducerBuyFill({
  dependencies,
  order,
  symbol,
  allowTerminalPartialFill = false,
} = {}) {
  const normalizedDependencies = normalizeLegacyPositionReducerDependencies(dependencies)
  traceLprOrder({
    dependencies: normalizedDependencies,
    stage: "buy_fill.received",
    symbol,
    order,
    allowTerminalPartialFill,
  })
  const classification = classifyAndTraceLegacyPositionReducerBuyFill({
    dependencies: normalizedDependencies,
    order,
    symbol,
    allowTerminalPartialFill,
  })
  if (!classification.eligible) {
    traceLprOrder({
      dependencies: normalizedDependencies,
      stage: "buy_fill.ignored",
      symbol,
      order,
      reason: "BUY_FILL_NOT_ELIGIBLE",
    })
    return null
  }
  const shutdownResult = await deferBuyFillForShutdown({
    dependencies: normalizedDependencies,
    order,
    symbol,
    terminalPartialFill: classification.terminalPartialFill,
  })
  if (shutdownResult) {
    return shutdownResult
  }
  const activeSellTransition = await reconcileBuyFillActiveSell({
    dependencies: normalizedDependencies,
    order,
    symbol,
  })
  if (activeSellTransition.result) {
    return activeSellTransition.result
  }
  return createBuyFillRecalculationResult({
    dependencies: normalizedDependencies,
    order,
    symbol,
    classification,
    activeSellTransition,
  })
}

/**
 * Complete a deferred Legacy Position Reducer SELL recalculation after the active SELL reaches terminal state.
 *
 * @param {object} options
 * @param {object} options.dependencies - Runtime state and deferred-evaluation ports.
 * @param {object} options.order - Canonical terminal SELL order.
 * @param {string} options.symbol - Affected market symbol.
 * @returns {object|null} A transition result when a deferred replan is completed; otherwise null.
 */
export function completeDeferredLegacyPositionReducerSellRecalculation({ dependencies, order, symbol } = {}) {
  const { state } = dependencies
  if (order.side !== "SELL" || !state.replacementIntents.has(symbol)) {
    return null
  }
  if (!isTerminalLegacyPositionReducerOrderStatus(order.status) ||
      !state.reconciledTerminalOrderClientIds.has(order.clientOrderId)) {
    return null
  }
  state.replacementIntents.delete(symbol)
  const recalculation = scheduleLegacyPositionReducerSellRecalculation({ order })
  return toResult({
    data: {
      ...recalculation.data,
      terminalFillHistoryReconciled: true,
    },
  })
}

/**
 * Handle Legacy Position Reducer BUY order status transitions and their associated SELL-repricing decisions.
 *
 * @param {object} options
 * @param {object} options.dependencies - Runtime state and lifecycle ports.
 * @param {object} options.order - Canonical BUY order.
 * @param {string} options.symbol - Affected market symbol.
 * @param {boolean} [options.recoveryMode] - Whether the event is being reconciled during recovery.
 * @returns {Promise<object|null>} A transition result when handled; otherwise null.
 */
export async function handleLegacyPositionReducerBuyOrderStatus({
  dependencies,
  order,
  symbol,
  recoveryMode,
} = {}) {
  const { state } = dependencies
  const terminalBuyResult = await handlePartiallyFilledLegacyPositionReducerBuyTerminal({
    dependencies,
    order,
    symbol,
    recoveryMode,
  })
  if (terminalBuyResult) {
    return terminalBuyResult
  }
  if (recoveryMode === true &&
      order.side === "BUY" &&
      ["PARTIALLY_FILLED", "FILLED"].includes(order.status)) {
    return deferLegacyPositionReducerBuyReconciliation({
      state,
      order,
      symbol,
    })
  }
  return handleLegacyPositionReducerBuyFill({
    dependencies,
    order,
    symbol,
  })
}
