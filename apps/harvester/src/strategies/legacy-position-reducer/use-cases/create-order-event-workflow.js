import { toResult } from "@coinzilla/utils"
import { isLegacyPositionReducerStrategyId } from "../../../shared/domain/strategy-ids.js"
import {
  handleUnreconciledLegacyPositionReducerSell,
  isTerminalLegacyPositionReducerOrderStatus,
} from "./create-unknown-sell-reconciliation-workflow.js"
import {
  completeDeferredLegacyPositionReducerSellRecalculation,
  handleLegacyPositionReducerBuyOrderStatus,
} from "./create-sell-repricing-workflow.js"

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
export async function handleLegacyPositionReducerOrderStatus({ dependencies, order, symbol, recoveryMode } = {}) {
  const { state, pause } = dependencies
  const legacyPositionReducerDependencies = {
    ...dependencies,
    getLegacyPositionReducerSellPlan:
      dependencies.getLegacyPositionReducerSellPlan ?? dependencies.getStrategySellPlan,
  }
  const ownership = state.registry.getOwnership?.({
    clientOrderId: order.clientOrderId,
    brokerOrderId: order.brokerOrderId,
  })
  if (!isLegacyPositionReducerStrategyId(ownership?.strategyId)) {
    return null
  }

  const unreconciledSellResult = await handleUnreconciledLegacyPositionReducerSell({
    state,
    pause,
    order,
    symbol,
  })
  if (unreconciledSellResult) {
    return unreconciledSellResult
  }

  const buyStatusResult = await handleLegacyPositionReducerBuyOrderStatus({
    dependencies: legacyPositionReducerDependencies,
    order,
    symbol,
    recoveryMode,
  })
  if (buyStatusResult) {
    return buyStatusResult
  }

  const deferredSellRecalculation = await completeDeferredLegacyPositionReducerSellRecalculation({
    dependencies: legacyPositionReducerDependencies,
    order,
    symbol,
  })
  if (deferredSellRecalculation) {
    return deferredSellRecalculation
  }

  const terminalOrder = isTerminalLegacyPositionReducerOrderStatus(order.status)
  return toResult({
    data: {
      order,
      legacyPositionReducerOrder: true,
      waitingForTerminalState: !terminalOrder,
      terminalFillHistoryReconciled: terminalOrder,
    },
  })
}

