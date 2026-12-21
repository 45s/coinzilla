import { toResult } from "@coinzilla/utils"
import { emitSafeOrderDiagnostic } from "../../../application/logging/emit-safe-order-diagnostic.js"
import { isLegacyPositionReducerStrategyId } from "../../../shared/domain/strategy-ids.js"
import {
  handleUnreconciledLegacyPositionReducerSell,
  isTerminalLegacyPositionReducerOrderStatus,
} from "./create-unknown-sell-reconciliation-workflow.js"
import {
  completeDeferredLegacyPositionReducerSellRecalculation,
  handleLegacyPositionReducerBuyOrderStatus,
} from "./create-sell-repricing-workflow.js"

function createLprOrderEventTrace({ logger, order, symbol, enabled } = {}) {
  return (event) => {
    if (enabled === true) {
      emitSafeOrderDiagnostic({
        logger,
        record: {
          ...event,
          message: `LPR_ORDER_TRACE order_event.${event.stage}`,
          symbol,
          order,
        },
      })
    }
  }
}

/**
 * Legacy Position Reducer order-event entry point.
 * Shared event orchestration delegates strategy-specific lifecycle decisions to
 * the Legacy Position Reducer-owned reconciliation and repricing workflows.
 */

/**
 * Dispatch one owned order event through the Legacy Position Reducer lifecycle.
 *
 * @param {object} options
 * @param {object} options.dependencies - Shared runtime ports and current state.
 * @param {object} options.order - Canonical order event being processed.
 * @param {string} options.symbol - Market symbol used for scoped state and diagnostics.
 * @param {boolean} [options.recoveryMode] - Whether the event is being reconciled during recovery.
 * @returns {Promise<object|null>} A transition result for an LPR-owned order, or null for another strategy.
 */
async function handleUnreconciledSellEvent({ state, pause, order, symbol, trace }) {
  const result = await handleUnreconciledLegacyPositionReducerSell({
    state,
    pause,
    order,
    symbol,
  })
  trace({
    stage: result ? "unreconciled_sell_handled" : "unreconciled_sell_not_handled",
    result: result ?? undefined,
  })
  return result
}

async function handleBuyStatusEvent({ dependencies, order, symbol, recoveryMode, trace }) {
  const result = await handleLegacyPositionReducerBuyOrderStatus({
    dependencies,
    order,
    symbol,
    recoveryMode,
  })
  trace({
    stage: result ? "buy_status_handled" : "buy_status_not_handled",
    result: result ?? undefined,
  })
  return result
}

async function handleDeferredSellRecalculationEvent({
  dependencies,
  order,
  symbol,
  recoveryMode,
  trace,
}) {
  if (recoveryMode === true) {
    trace({
      stage: "deferred_sell_recalculation_skipped_recovery_mode",
    })
    return null
  }
  const result = await completeDeferredLegacyPositionReducerSellRecalculation({
    dependencies,
    order,
    symbol,
  })
  trace({
    stage: result ? "deferred_sell_recalculation_handled" : "deferred_sell_recalculation_not_handled",
    result: result ?? undefined,
  })
  return result
}

function createLegacyPositionReducerOrderEventDependencies({ dependencies }) {
  return {
    ...dependencies,
    getLegacyPositionReducerSellPlan:
      dependencies.getLegacyPositionReducerSellPlan ?? dependencies.getStrategySellPlan,
  }
}

async function handleOwnedLegacyPositionReducerOrderEvent({
  state,
  pause,
  dependencies,
  recoveryMode,
  eventContext,
}) {
  const unreconciledSell = await handleUnreconciledSellEvent({
    state,
    pause,
    ...eventContext,
  })
  if (unreconciledSell) {
    return unreconciledSell
  }
  const buyStatus = await handleBuyStatusEvent({
    dependencies,
    recoveryMode,
    ...eventContext,
  })
  if (buyStatus) {
    return buyStatus
  }
  return handleDeferredSellRecalculationEvent({
    dependencies,
    recoveryMode,
    ...eventContext,
  })
}

export async function handleLegacyPositionReducerOrderStatus({
  dependencies,
  order,
  symbol,
  recoveryMode,
} = {}) {
  const { state, pause, logger } = dependencies
  const trace = createLprOrderEventTrace({
    logger,
    order,
    symbol,
    enabled: dependencies.debugLprSellOrder === true,
  })
  trace({
    stage: "received",
    recoveryMode: recoveryMode === true,
  })
  const ownership = state.registry.getOwnership?.({
    clientOrderId: order.clientOrderId,
    brokerOrderId: order.brokerOrderId,
  })
  trace({
    stage: "ownership_resolved",
    ownership: ownership ?? null,
  })
  if (!isLegacyPositionReducerStrategyId(ownership?.strategyId)) {
    trace({ stage: "ignored_non_lpr_order" })
    return null
  }
  const eventContext = {
    order,
    symbol,
    trace,
  }
  const handled = await handleOwnedLegacyPositionReducerOrderEvent({
    state,
    pause,
    dependencies: createLegacyPositionReducerOrderEventDependencies({
      dependencies,
    }),
    recoveryMode,
    eventContext,
  })
  if (handled) {
    return handled
  }
  const terminalOrder = isTerminalLegacyPositionReducerOrderStatus(order.status)
  trace({
    stage: "completed_without_special_handler",
    terminalOrder,
  })
  return toResult({
    data: {
      order,
      legacyPositionReducerOrder: true,
      waitingForTerminalState: !terminalOrder,
      terminalFillHistoryReconciled: terminalOrder,
    },
  })
}