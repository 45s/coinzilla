import { compareDecimal, subtractDecimal, toResult } from "@coinzilla/utils"
import { StrategyId } from "../../../domain/strategies/strategy-ids.js"
import {
  RECOVERY_SELLER_TRANSITION_ERROR_CODES,
  RecoverySellerStopAcknowledgementError,
  RecoverySellerTransitionError,
} from "../../../domain/strategies/recovery-seller/recovery-seller-transition-error.js"
import { failureResult, withFailure } from "../../recovery-failure.js"
import {
  deferRecoverySellerBuyReconciliation,
  isTerminalRecoverySellerOrderStatus,
  validateSingleActiveRecoverySellerSell,
} from "./create-unknown-sell-reconciliation-workflow.js"

/**
 * Recovery Seller BUY-fill to SELL-repricing workflow.
 * The module owns account refresh, target comparison, durable STOP handling,
 * exact SELL cancellation, and deferred re-evaluation for a confirmed BUY fill.
 */

async function cancelActiveRecoverySellerSell({ dependencies, order, symbol } = {}) {
  const ownership = dependencies.state.registry.getOwnership({
    clientOrderId: order.clientOrderId,
    brokerOrderId: order.brokerOrderId,
  })
  dependencies.state.replacementIntents.add(symbol)
  const cancellation = await dependencies.cancelAndReconcileRecoverySells({
    symbol,
    marketId: order.market.id,
    strategyId: StrategyId.RECOVERY_SELLER,
    positionId: ownership?.positionId,
    cycleId: ownership?.cycleId,
  })
  if (!cancellation?.ok) {
    return withFailure(cancellation, {
      category: "ORDER_TRANSITION",
      stage: "RS_RECOVERY_SELL_RECALCULATION_CANCELLATION",
      retryable: true,
    })
  }
  if (cancellation.data?.deferred === true) {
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
  const refreshFailure = await refreshRecoverySellerAccountAfterSellReconciliation({
    dependencies,
    symbol,
  })
  if (refreshFailure) {
    return refreshFailure
  }
  dependencies.state.replacementIntents.delete(symbol)
  return undefined
}

function createRecoverySellerPostCancellationRefreshFailure({ symbol, cause } = {}) {
  return failureResult({
    error: new RecoverySellerTransitionError({
      message: "Recovery Seller account custody refresh failed after canonical SELL cancellation reconciliation",
      code: RECOVERY_SELLER_TRANSITION_ERROR_CODES.SELL_RECONCILIATION_ACCOUNT_REFRESH_FAILED,
      symbol,
      stage: "RS_SELL_RECONCILIATION_ACCOUNT_REFRESH",
      cause,
    }),
    category: "REST_RECONCILIATION",
    stage: "RS_SELL_RECONCILIATION_ACCOUNT_REFRESH",
    retryable: true,
  })
}

async function refreshRecoverySellerAccountAfterSellReconciliation({ dependencies, symbol } = {}) {
  if (typeof dependencies.refreshAccountSnapshot !== "function") {
    return createRecoverySellerPostCancellationRefreshFailure({
      symbol,
      cause: new TypeError("Recovery Seller post-cancellation account refresh is unavailable"),
    })
  }
  try {
    const refreshResult = await dependencies.refreshAccountSnapshot({
      reason: "RECOVERY_SELLER_SELL_RECONCILED",
    })
    if (refreshResult?.ok === false) {
      return refreshResult
    }
    return undefined
  } catch (cause) {
    return createRecoverySellerPostCancellationRefreshFailure({
      symbol,
      cause,
    })
  }
}

function scheduleRecoverySellerSellRecalculation({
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

function deferRecoverySellerBuyFillDuringShutdown({
  state,
  symbol,
  order,
  terminalPartialFill = false,
} = {}) {
  state.shutdownRecoveryReplanSymbols.add(symbol)
  return toResult({
    data: {
      order,
      recoverySellerOrder: true,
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
    error: new RecoverySellerTransitionError({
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

async function requestDurableRecoverySellerStop({ dependencies, order, transitionError }) {
  try {
    return await dependencies.latchRecoverySellerStop({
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

async function recordRecoverySellerPartialBuyTerminalSafety({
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
  const transitionError = new RecoverySellerTransitionError({
    message: "Recovery Seller BUY ended before full fill; stop new BUY admission while preserving confirmed inventory",
    code: RECOVERY_SELLER_TRANSITION_ERROR_CODES.BUY_TERMINAL_PARTIAL_FILL,
    symbol,
    stage: "RS_PARTIALLY_FILLED_BUY_TERMINAL",
  })
  const stage = "RS_PARTIALLY_FILLED_BUY_TERMINAL_STOP"
  if (typeof dependencies.latchRecoverySellerStop !== "function") {
    return createTerminalPartialBuyStopFailure({
      symbol,
      stage,
      cause: transitionError,
      code: RECOVERY_SELLER_TRANSITION_ERROR_CODES.STOP_WORKFLOW_UNAVAILABLE,
      message: "Terminal partial Recovery Seller BUY requires the durable STOP workflow",
    })
  }
  const stopResult = await requestDurableRecoverySellerStop({
    dependencies,
    order,
    transitionError,
  })
  if (stopResult?.ok !== true || stopResult.data?.durable !== true) {
    return createTerminalPartialBuyStopFailure({
      symbol,
      stage,
      cause: stopResult?.errors?.[0] ?? transitionError,
      code: RECOVERY_SELLER_TRANSITION_ERROR_CODES.STOP_ACKNOWLEDGEMENT_NOT_DURABLE,
      message: "Terminal partial Recovery Seller BUY STOP was not durably acknowledged",
    })
  }
  return undefined
}

/**
 * Latch the buy-admission STOP and re-evaluate SELL coverage when a partially filled BUY terminates.
 *
 * @param {object} options
 * @param {object} options.dependencies - Runtime state, durable Recovery Seller STOP and repricing ports.
 * @param {object} options.order - Terminal partially filled BUY order.
 * @param {string} options.symbol - Affected market symbol.
 * @param {boolean} [options.recoveryMode] - Whether reconciliation is running in recovery mode.
 * @returns {Promise<object|null>} A transition result when the terminal partial BUY is handled; otherwise null.
 */
export async function handlePartiallyFilledRecoverySellerBuyTerminal({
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
    return deferRecoverySellerBuyReconciliation({
      state,
      order,
      symbol,
    })
  }
  const shutdown = isStopping?.() === true
  const stopFailure = await recordRecoverySellerPartialBuyTerminalSafety({
    dependencies,
    state,
    order,
    symbol,
    shutdown,
  })
  if (stopFailure) {
    return stopFailure
  }
  return handleRecoverySellerBuyFill({
    dependencies,
    order,
    symbol,
    allowTerminalPartialFill: true,
  })
}

function hasEligibleRecoverySellerSellDecision({ sellDecision, orderIntent }) {
  return sellDecision?.decision?.outcome === "SUBMIT" && Boolean(orderIntent)
}

function getRecoverySellerSellQuantity({ activeSell }) {
  return activeSell?.originalQuantity?.amount ?? activeSell?.quantity?.amount
}

function getRecoverySellerSellPrice({ activeSell }) {
  return activeSell?.limitPrice?.amount ?? activeSell?.price?.amount
}

function isRecoverySellerSellTargetUnchanged({ activeSell, sellDecision } = {}) {
  const orderIntent = sellDecision?.orderIntent
  if (!hasEligibleRecoverySellerSellDecision({
    sellDecision,
    orderIntent,
  })) {
    return false
  }
  const quantity = getRecoverySellerSellQuantity({ activeSell })
  const price = getRecoverySellerSellPrice({ activeSell })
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

function createRecoverySellerStopFailureResult({ error } = {}) {
  return {
    result: failureResult({
      error,
      category: "ACCOUNTING_INTEGRITY",
      stage: "RS_SELL_TARGET_STOP",
      retryable: false,
    }),
  }
}

function createRecoverySellerStopWorkflowUnavailableResult({ symbol } = {}) {
  return createRecoverySellerStopFailureResult({
    error: new RecoverySellerTransitionError({
      message: "Ineligible Recovery Seller SELL target requires the durable STOP workflow",
      code: "HARVESTER_RS_STOP_WORKFLOW_UNAVAILABLE",
      symbol,
      stage: "RS_SELL_TARGET_STOP",
    }),
  })
}

function createRecoverySellerStopAcknowledgementFailureResult({ stopResult, cause, symbol } = {}) {
  return createRecoverySellerStopFailureResult({
    error: stopResult?.errors?.[0] ?? new RecoverySellerStopAcknowledgementError({
      symbol,
      cause,
    }),
  })
}

function createIneligibleRecoverySellerSellTargetError({ symbol } = {}) {
  return new RecoverySellerTransitionError({
    message: "Recovery Seller refreshed target has no eligible replacement SELL plan",
    code: "HARVESTER_RS_SELL_TARGET_INELIGIBLE",
    symbol,
    stage: "RS_SELL_TARGET_PREVIEW",
  })
}

async function deferIneligibleRecoverySellerSellTarget({
  dependencies,
  activeSell,
  order,
} = {}) {
  const symbol = order?.market?.symbol
  const error = createIneligibleRecoverySellerSellTargetError({ symbol })
  if (typeof dependencies.latchRecoverySellerStop !== "function") {
    return createRecoverySellerStopWorkflowUnavailableResult({ symbol })
  }
  let stopResult
  try {
    stopResult = await dependencies.latchRecoverySellerStop({
      order: activeSell,
      reason: "SELL_TARGET_NOT_ELIGIBLE",
      error,
    })
  } catch (stopError) {
    return createRecoverySellerStopFailureResult({ error: stopError })
  }
  if (stopResult?.ok !== true || stopResult.data?.durable !== true) {
    return createRecoverySellerStopAcknowledgementFailureResult({
      stopResult,
      cause: error,
      symbol,
    })
  }
  return {
    result: toResult({
      data: {
        order,
        recoverySellerOrder: true,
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

function createRecoverySellerSellPlanPreviewFailure({ symbol, message, code, cause, retryable }) {
  return failureResult({
    error: new RecoverySellerTransitionError({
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

async function getRecoverySellerSellPlanForPreview({ dependencies, state, symbol } = {}) {
  if (typeof dependencies.refreshAccountSnapshot !== "function" ||
      typeof dependencies.getRecoverySellerSellPlan !== "function") {
    return createRecoverySellerSellPlanPreviewFailure({
      symbol,
      message: "Recovery Seller SELL-target preview requires account refresh and runtime planning",
      code: "HARVESTER_RS_SELL_TARGET_PREVIEW_UNAVAILABLE",
      retryable: false,
    })
  }
  try {
    const refreshResult = await dependencies.refreshAccountSnapshot({
      reason: "RECOVERY_SELLER_BUY_FILL",
    })
    if (refreshResult?.ok === false) {
      return refreshResult
    }
    const sellPlanResult = await dependencies.getRecoverySellerSellPlan({
      state,
      symbol,
    })
    if (sellPlanResult?.ok === true) {
      return sellPlanResult
    }
    return sellPlanResult ?? createRecoverySellerSellPlanPreviewFailure({
      symbol,
      message: "Recovery Seller sell-target preview failed",
      code: "HARVESTER_RS_SELL_TARGET_PREVIEW_FAILED",
      retryable: true,
    })
  } catch (cause) {
    return createRecoverySellerSellPlanPreviewFailure({
      symbol,
      message: "Recovery Seller sell-target preview threw before a replacement decision was produced",
      code: "HARVESTER_RS_SELL_TARGET_PREVIEW_FAILED",
      cause,
      retryable: true,
    })
  }
}

async function getRecoverySellerSellTargetPreview({
  dependencies,
  activeSell,
  order,
  state,
  symbol,
} = {}) {
  const sellPlanResult = await getRecoverySellerSellPlanForPreview({
    dependencies,
    state,
    symbol,
  })
  if (sellPlanResult?.ok !== true) {
    return { result: sellPlanResult }
  }
  const sellDecision = sellPlanResult.data?.sellDecision
  if (!hasEligibleRecoverySellerSellDecision({
    sellDecision,
    orderIntent: sellDecision?.orderIntent,
  })) {
    return deferIneligibleRecoverySellerSellTarget({
      dependencies,
      activeSell,
      order,
    })
  }
  return {
    accountSnapshotRefreshed: true,
    unchanged: isRecoverySellerSellTargetUnchanged({
      activeSell,
      sellDecision,
    }),
    orderIntent: sellDecision.orderIntent,
  }
}

async function reconcileActiveRecoverySellerSellForBuyFill({
  dependencies,
  activeSell,
  order,
  state,
  symbol,
} = {}) {
  const preview = await getRecoverySellerSellTargetPreview({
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
          recoverySellerOrder: true,
          recoverySellUnchanged: true,
          accountSnapshotRefreshed: preview.accountSnapshotRefreshed,
          reevaluate: false,
          reasonCode: "RECOVERY_SELL_TARGET_UNCHANGED",
        },
      }),
    }
  }
  const cancellation = await cancelActiveRecoverySellerSell({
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
function classifyRecoverySellerBuyFill({ order, allowTerminalPartialFill }) {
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

async function reconcileExistingRecoverySellerSellForBuyFill({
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
  const activeSellTransition = await reconcileActiveRecoverySellerSellForBuyFill({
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

function createRecoverySellerBuyFillResult({ order, accountSnapshotRefreshed, terminalPartialFill }) {
  return toResult({
    data: {
      ...scheduleRecoverySellerSellRecalculation({
        order,
        accountSnapshotRefreshed,
      }).data,
      recoverySellerOrder: true,
      waitingForFullFill: order.status === "PARTIALLY_FILLED",
      buyOrderFullyFilled: order.status === "FILLED",
      ...(terminalPartialFill ? { buyOrderTerminal: true } : {}),
    },
  })
}

export async function handleRecoverySellerBuyFill({
  dependencies,
  order,
  symbol,
  allowTerminalPartialFill = false,
} = {}) {
  const classification = classifyRecoverySellerBuyFill({
    order,
    allowTerminalPartialFill,
  })
  if (!classification.eligible) {
    return null
  }
  const { terminalPartialFill } = classification
  const { state, isStopping } = dependencies
  if (isStopping?.() === true) {
    return deferRecoverySellerBuyFillDuringShutdown({
      state,
      symbol,
      order,
      terminalPartialFill,
    })
  }
  const activeSellCheck = await validateSingleActiveRecoverySellerSell({
    dependencies,
    order,
    symbol,
  })
  if (activeSellCheck.result) {
    return activeSellCheck.result
  }
  const activeSellTransition = await reconcileExistingRecoverySellerSellForBuyFill({
    dependencies,
    activeSells: activeSellCheck.activeSells,
    order,
    state,
    symbol,
  })
  if (activeSellTransition.result) {
    return activeSellTransition.result
  }
  const { accountSnapshotRefreshed } = activeSellTransition
  return createRecoverySellerBuyFillResult({
    order,
    accountSnapshotRefreshed,
    terminalPartialFill,
  })
}

/**
 * Complete a deferred Recovery Seller SELL recalculation after the active SELL reaches terminal state.
 *
 * @param {object} options
 * @param {object} options.dependencies - Runtime state and deferred-evaluation ports.
 * @param {object} options.order - Canonical terminal SELL order.
 * @param {string} options.symbol - Affected market symbol.
 * @returns {object|null} A transition result when a deferred replan is completed; otherwise null.
 */
export function completeDeferredRecoverySellerSellRecalculation({ dependencies, order, symbol } = {}) {
  const { state } = dependencies
  if (order.side !== "SELL" || !state.replacementIntents.has(symbol)) {
    return null
  }
  if (!isTerminalRecoverySellerOrderStatus(order.status) ||
      !state.reconciledTerminalOrderClientIds.has(order.clientOrderId)) {
    return null
  }
  state.replacementIntents.delete(symbol)
  return scheduleRecoverySellerSellRecalculation({ order })
}

/**
 * Handle Recovery Seller BUY order status transitions and their associated SELL-repricing decisions.
 *
 * @param {object} options
 * @param {object} options.dependencies - Runtime state and lifecycle ports.
 * @param {object} options.order - Canonical BUY order.
 * @param {string} options.symbol - Affected market symbol.
 * @param {boolean} [options.recoveryMode] - Whether the event is being reconciled during recovery.
 * @returns {Promise<object|null>} A transition result when handled; otherwise null.
 */
export async function handleRecoverySellerBuyOrderStatus({
  dependencies,
  order,
  symbol,
  recoveryMode,
} = {}) {
  const { state } = dependencies
  const terminalBuyResult = await handlePartiallyFilledRecoverySellerBuyTerminal({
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
    return deferRecoverySellerBuyReconciliation({
      state,
      order,
      symbol,
    })
  }
  return handleRecoverySellerBuyFill({
    dependencies,
    order,
    symbol,
  })
}

