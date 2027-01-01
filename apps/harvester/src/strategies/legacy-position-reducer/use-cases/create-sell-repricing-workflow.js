import { compareDecimal, toResult } from "@coinzilla/utils"
import { emitSafeOrderDiagnostic } from "../../../application/logging/emit-safe-order-diagnostic.js"

import { cancelActiveLegacyPositionReducerSell } from "./cancel-active-sell.js"
import { getLegacyPositionReducerSellTargetPreview } from "./sell-target-preview.js"
import { handleTerminalPartialBuy } from "./handle-terminal-partial-buy.js"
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

function normalizeLegacyPositionReducerDependencies(dependencies = {}) {
  return {
    ...dependencies,
    getLegacyPositionReducerSellPlan: dependencies.getLegacyPositionReducerSellPlan,
    latchLegacyPositionReducerStop: dependencies.latchLegacyPositionReducerStop,
  }
}

/**
 * Latch durable STOP for a terminal partial BUY before allowing its confirmed inventory to replan SELL coverage.
 *
 * @param {object} options - Terminal BUY event and its runtime dependencies.
 * @returns {Promise<object|null>} The handled transition, or null when the event is not a terminal partial BUY.
 */
export async function handlePartiallyFilledLegacyPositionReducerBuyTerminal({
  dependencies,
  order,
  symbol,
  recoveryMode,
} = {}) {
  return handleTerminalPartialBuy({
    dependencies,
    order,
    symbol,
    recoveryMode,
    handleBuyFill: handleLegacyPositionReducerBuyFill,
  })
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
    traceLprOrder,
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
    traceLprOrder,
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
