import { toResult } from "@coinzilla/utils"
import { StrategyId } from "../../../domain/strategies/strategy-ids.js"
import {
  handleUnreconciledRecoverySellerSell,
  isTerminalRecoverySellerOrderStatus,
} from "./create-unknown-sell-reconciliation-workflow.js"
import {
  completeDeferredRecoverySellerSellRecalculation,
  handleRecoverySellerBuyOrderStatus,
} from "./create-sell-repricing-workflow.js"

/**
 * Recovery Seller order-event entry point.
 * Shared event orchestration delegates strategy-specific lifecycle decisions to
 * the Recovery Seller-owned reconciliation and repricing workflows.
 */

/**
 * Dispatch one owned order event through the Recovery Seller lifecycle.
 *
 * @param {object} options
 * @param {object} options.dependencies - Shared runtime ports and current state.
 * @param {object} options.order - Canonical order event being processed.
 * @param {string} options.symbol - Market symbol used for scoped state and diagnostics.
 * @param {boolean} [options.recoveryMode] - Whether the event is being reconciled during recovery.
 * @returns {Promise<object|null>} A transition result for an RS-owned order, or null for another strategy.
 */
export async function handleRecoverySellerOrderStatus({ dependencies, order, symbol, recoveryMode } = {}) {
  const { state, pause } = dependencies
  const ownership = state.registry.getOwnership?.({
    clientOrderId: order.clientOrderId,
    brokerOrderId: order.brokerOrderId,
  })
  if (ownership?.strategyId !== StrategyId.RECOVERY_SELLER) {
    return null
  }

  const unreconciledSellResult = await handleUnreconciledRecoverySellerSell({
    state,
    pause,
    order,
    symbol,
  })
  if (unreconciledSellResult) {
    return unreconciledSellResult
  }

  const buyStatusResult = await handleRecoverySellerBuyOrderStatus({
    dependencies,
    order,
    symbol,
    recoveryMode,
  })
  if (buyStatusResult) {
    return buyStatusResult
  }

  const deferredSellRecalculation = await completeDeferredRecoverySellerSellRecalculation({
    dependencies,
    order,
    symbol,
  })
  if (deferredSellRecalculation) {
    return deferredSellRecalculation
  }

  const terminalOrder = isTerminalRecoverySellerOrderStatus(order.status)
  return toResult({
    data: {
      order,
      recoverySellerOrder: true,
      waitingForTerminalState: !terminalOrder,
      terminalFillHistoryReconciled: terminalOrder,
    },
  })
}

