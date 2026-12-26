import { createAggressiveGridStateWorkflow } from "./create-grid-state-workflow.js"
import { createAggressiveGridFillAccountingWorkflow } from "./create-grid-fill-accounting-workflow.js"
import { createAggressiveGridTerminalReconciliationWorkflow } from "./create-grid-terminal-reconciliation-workflow.js"

/**
 * Compose the Aggressive strategy's account-scoped Portfolio capabilities.
 *
 * The shared Portfolio workflow supplies account state and the serialized
 * transition queue. Strategy-owned workflows implement grid and accounting
 * behavior behind those injected application ports.
 *
 * @param {object} options
 * @param {object} options.state Shared account runtime state.
 * @param {Function} options.enqueueTransition Account-wide serialized transition port.
 * @param {Function} options.collectThirdAssetCommissions Shared commission-asset collector.
 * @param {Function} options.captureThirdAssetCommissionBaselines Shared commission-baseline persistence effect.
 * @param {object} [options.logger] Structured workflow logger.
 * @param {Function} [options.onCommissionAsset] Optional durable commission-baseline callback.
 * @returns {object} Aggressive accounting, inventory and grid-state operations.
 */
export function createPortfolioCapabilities({
  state,
  enqueueTransition,
  collectThirdAssetCommissions,
  captureThirdAssetCommissionBaselines,
  logger,
  onCommissionAsset,
} = {}) {
  if (!state || typeof state !== "object") {
    throw new TypeError("REASON: Aggressive Portfolio capabilities require shared account state")
  }
  if (typeof enqueueTransition !== "function") {
    throw new TypeError("REASON: Aggressive Portfolio capabilities require the account transition queue")
  }
  if (typeof collectThirdAssetCommissions !== "function") {
    throw new TypeError("REASON: Aggressive Portfolio capabilities require the shared commission collector")
  }
  if (typeof captureThirdAssetCommissionBaselines !== "function") {
    throw new TypeError("REASON: Aggressive Portfolio capabilities require the shared commission-baseline effect")
  }
  return {
    ...createAggressiveGridStateWorkflow({
      state,
      enqueueTransition,
    }),
    ...createAggressiveGridFillAccountingWorkflow({
      state,
      enqueueTransition,
      collectThirdAssetCommissions,
      captureThirdAssetCommissionBaselines,
      logger,
      onCommissionAsset,
    }),
    ...createAggressiveGridTerminalReconciliationWorkflow({
      state,
      enqueueTransition,
    }),
  }
}
