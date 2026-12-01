import { compareDecimal } from "@coinzilla/utils"
import { Portfolio } from "../portfolio/portfolio.js"
import {
  getAggressiveInventorySnapshot,
} from "./aggressive/aggressive-inventory-basis.js"
import { resolveAggressiveMode } from "./aggressive/resolve-aggressive-mode.js"
import { StrategyId } from "./strategy-ids.js"

function resolveAggressiveModeState({
  position,
  marketId,
  pairConfig,
  inventoryBasisLedger,
  marketId,
  currentMode,
  recoveryCycleCompleted,
} = {}) {
  if (pairConfig.investment === undefined) {
    return undefined
  }
  const activeBaseQuantity = position?.baseQuantity.amount ?? "0"
  let snapshot
  if (inventoryBasisLedger) {
    snapshot = getAggressiveInventorySnapshot({
      ledger: inventoryBasisLedger,
      marketId,
    })
  } else if (compareDecimal({
    left: activeBaseQuantity,
    right: "0",
  }) > 0) {
    return {
      blocker: "AGGRESSIVE_INVENTORY_BASIS_REQUIRED",
    }
  } else {
    snapshot = {
      activeBaseQuantity: "0",
      activeBuyCostBasis: "0",
    }
  }
  if (compareDecimal({
    left: snapshot.activeBaseQuantity,
    right: activeBaseQuantity,
  }) !== 0) {
    return {
      blocker: "AGGRESSIVE_INVENTORY_BASIS_RECONCILIATION_REQUIRED",
    }
  }
  const mode = resolveAggressiveMode({
    currentMode,
    activeBuyCostBasis: snapshot.activeBuyCostBasis,
    investmentBudget: pairConfig.investment,
    recoveryCycleCompleted,
  })
  return Object.freeze({
    ...mode,
    activeBaseQuantity: snapshot.activeBaseQuantity,
    activeBuyCostBasis: snapshot.activeBuyCostBasis,
  })
}

/**
 * Evaluate the currently specified Aggressive policy without side effects.
 * Unresolved order-planning and execution rules remain explicit blockers.
 */
export function evaluateAggressiveStrategy({
  marketPrice,
  pairConfig,
  portfolio,
  inventoryBasisLedger,
  marketId,
  currentMode = "GRID",
  recoveryCycleCompleted = false,
} = {}) {
  if (!marketPrice || typeof marketPrice.symbol !== "string") {
    throw new TypeError("Aggressive strategy requires a validated marketPrice")
  }
  if (!pairConfig || typeof pairConfig !== "object" || Array.isArray(pairConfig)) {
    throw new TypeError("Aggressive strategy requires pairConfig")
  }
  if (!(portfolio instanceof Portfolio)) {
    throw new TypeError("Aggressive strategy requires a Portfolio")
  }

  const position = portfolio.getPosition({
    symbol: marketPrice.symbol,
    strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
  })
  // Active strategy inventory is the only inventory that blocks new BUY
  // planning. Retained freeBaseQuantity is deliberately excluded.
  const hasInventory = compareDecimal({
    left: position?.baseQuantity.amount ?? "0",
    right: "0",
  }) > 0
  const blockers = hasInventory
    ? ["SELL_PRICE_FORMULA_UNRESOLVED", "MAX_PRICE_DROP_FORMULA_UNRESOLVED"]
    : ["BUY_GRID_DEPTH_NOT_CONFIGURED"]

  const modeState = resolveAggressiveModeState({
    position,
    marketId: marketId ?? position?.market.id ?? marketPrice.marketId,
    pairConfig,
    inventoryBasisLedger,
    marketId,
    currentMode,
    recoveryCycleCompleted,
  })
  if (modeState?.blocker) {
    blockers.push(modeState.blocker)
  }
  if (!hasInventory && pairConfig.makerPercent !== 0) {
    blockers.push("PRICE_STEP_PERCENTAGE_FORMULA_UNRESOLVED")
  }

  return Object.freeze({
    action: "NO_ACTION",
    strategy: "AGGRESSIVE",
    symbol: marketPrice.symbol,
    reason: "Aggressive order planning is blocked by unresolved strategy rules; no order is requested.",
    blockers: Object.freeze(blockers),
    ...(modeState && !modeState.blocker
      ? {
        mode: modeState.mode,
        modeThreshold: modeState.threshold,
        activeBuyCostBasis: modeState.activeBuyCostBasis,
        activeBaseQuantity: modeState.activeBaseQuantity,
        enteredRecovery: modeState.enteredRecovery,
        resumedGrid: modeState.resumedGrid,
      }
      : {}),
    position: position?.value,
  })
}
