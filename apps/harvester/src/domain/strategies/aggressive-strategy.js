import { compareDecimal } from "@coinzilla/utils"
import { Portfolio } from "../portfolio/portfolio.js"
import { getAggressiveInventorySnapshot } from "./aggressive/aggressive-inventory-basis.js"
import { calculateAggressiveSellPlan } from "./aggressive/aggressive-sell-plan.js"
import { calculateAggressiveRecoverySellPlan } from "./aggressive/aggressive-recovery-sell-plan.js"
import { resolveAggressiveMode } from "./aggressive/resolve-aggressive-mode.js"
import { StrategyId } from "./strategy-ids.js"

function validateAggressiveInputs({ marketPrice, pairConfig, portfolio } = {}) {
  if (!marketPrice || typeof marketPrice.symbol !== "string") {
    throw new TypeError("Aggressive strategy requires a validated marketPrice")
  }
  if (!pairConfig || typeof pairConfig !== "object" || Array.isArray(pairConfig)) {
    throw new TypeError("Aggressive strategy requires pairConfig")
  }
  if (!(portfolio instanceof Portfolio)) {
    throw new TypeError("Aggressive strategy requires a Portfolio")
  }
}

function createEmptyInventorySnapshot() {
  return Object.freeze({
    activeBaseQuantity: "0",
    activeBuyCostBasis: "0",
    cycleOriginalBuyCostBasis: "0",
    cycleConfirmedNetSaleProceeds: "0",
    activeOriginalBuyCostBasis: "0",
    activeConfirmedNetSaleProceeds: "0",
  })
}

function resolveAggressiveModeState({
  position,
  marketId,
  pairConfig,
  inventoryBasisLedger,
  currentMode,
  recoveryCycleCompleted,
} = {}) {
  if (pairConfig.investment === undefined) {
    return undefined
  }
  const activeBaseQuantity = position?.baseQuantity.amount ?? "0"
  let snapshot
  if (inventoryBasisLedger && marketId) {
    snapshot = getAggressiveInventorySnapshot({
      ledger: inventoryBasisLedger,
      marketId,
    })
  } else if (inventoryBasisLedger && inventoryBasisLedger.lots.length === 0) {
    snapshot = createEmptyInventorySnapshot()
  } else if (inventoryBasisLedger) {
    return {
      blocker: "AGGRESSIVE_MARKET_ID_REQUIRED",
    }
  } else if (compareDecimal({
    left: activeBaseQuantity,
    right: "0",
  }) > 0) {
    return {
      blocker: "AGGRESSIVE_INVENTORY_BASIS_REQUIRED",
    }
  } else {
    snapshot = createEmptyInventorySnapshot()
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
    cycleOriginalBuyCostBasis: snapshot.cycleOriginalBuyCostBasis,
    cycleConfirmedNetSaleProceeds: snapshot.cycleConfirmedNetSaleProceeds,
    activeOriginalBuyCostBasis: snapshot.activeOriginalBuyCostBasis,
    activeConfirmedNetSaleProceeds: snapshot.activeConfirmedNetSaleProceeds,
  })
}

function hasSellPlanInputs({ pairConfig, feeRate, marketRules } = {}) {
  return pairConfig.minProfit !== undefined &&
    feeRate !== undefined &&
    marketRules &&
    typeof marketRules === "object" &&
    typeof marketRules.priceTickSize === "string" &&
    typeof marketRules.quantityStepSize === "string"
}

function createSellPlanForLot({ lot, pairConfig, feeRate, marketRules } = {}) {
  const plan = calculateAggressiveSellPlan({
    remainingBaseQuantity: lot.remainingBaseQuantity,
    originalQuoteCost: lot.originalQuoteCost,
    confirmedNetSaleProceeds: lot.confirmedNetSaleProceeds,
    minProfit: String(pairConfig.minProfit),
    feeRate: String(feeRate),
    priceTickSize: marketRules.priceTickSize,
    quantityStepSize: marketRules.quantityStepSize,
  })
  return Object.freeze({
    buyFillId: lot.buyFillId,
    ...plan,
  })
}

function createRecoverySellPlanState({
  modeState,
  pairConfig,
  feeRate,
  marketRules,
} = {}) {
  if (compareDecimal({
    left: modeState.activeBaseQuantity,
    right: "0",
  }) <= 0) {
    return {
      blocker: "AGGRESSIVE_RECOVERY_INVENTORY_EMPTY",
    }
  }
  const recoveryPlan = calculateAggressiveRecoverySellPlan({
    activeBaseQuantity: modeState.activeBaseQuantity,
    activeOriginalBuyCostBasis: modeState.activeOriginalBuyCostBasis,
    activeConfirmedNetSaleProceeds: modeState.activeConfirmedNetSaleProceeds,
    keepQuantity: String(pairConfig.keepQuantity ?? 0),
    minProfit: String(pairConfig.minProfit),
    feeRate: String(feeRate),
    priceTickSize: marketRules.priceTickSize,
    quantityStepSize: marketRules.quantityStepSize,
  })
  return Object.freeze({ recoveryPlan })
}

function createRecoverySellPlanState({ modeState, pairConfig, feeRate, marketRules } = {}) {
  if (compareDecimal({
    left: modeState.activeBaseQuantity,
    right: "0",
  }) <= 0) {
    return {
      blocker: "AGGRESSIVE_RECOVERY_INVENTORY_EMPTY",
    }
  }
  const recoveryPlan = calculateAggressiveRecoverySellPlan({
    activeBaseQuantity: modeState.activeBaseQuantity,
    activeOriginalBuyCostBasis: modeState.activeOriginalBuyCostBasis,
    activeConfirmedNetSaleProceeds: modeState.activeConfirmedNetSaleProceeds,
    keepQuantity: String(pairConfig.keepQuantity ?? 0),
    minProfit: String(pairConfig.minProfit),
    feeRate: String(feeRate),
    priceTickSize: marketRules.priceTickSize,
    quantityStepSize: marketRules.quantityStepSize,
  })
  return Object.freeze({ recoveryPlan })
}

function createGridSellPlanState({ marketId, pairConfig, inventoryBasisLedger, feeRate, marketRules } = {}) {
  const activeLots = inventoryBasisLedger.lots.filter((lot) =>
    lot.marketId === marketId &&
    compareDecimal({
      left: lot.remainingBaseQuantity,
      right: "0",
    }) > 0)
  const plans = activeLots.map((lot) => createSellPlanForLot({
    lot,
    pairConfig,
    feeRate,
    marketRules,
  }))
  return Object.freeze({ plans: Object.freeze(plans) })
}

function resolveAggressiveSellPlanState({
  hasInventory,
  marketId,
  pairConfig,
  inventoryBasisLedger,
  modeState,
  feeRate,
  marketRules,
} = {}) {
  if (!hasInventory) {
    return undefined
  }
  if (modeState?.blocker) {
    return {
      blocker: modeState.blocker,
    }
  }
  if (!inventoryBasisLedger || !marketId || !hasSellPlanInputs({
    pairConfig,
    feeRate,
    marketRules,
  })) {
    return {
      blocker: "AGGRESSIVE_SELL_PLAN_INPUTS_REQUIRED",
    }
  }
  if (modeState?.mode === "RECOVERY") {
    return createRecoverySellPlanState({ modeState, pairConfig, feeRate, marketRules })
  }
  return createGridSellPlanState({ marketId, pairConfig, inventoryBasisLedger, feeRate, marketRules })
}

function createBaseAggressiveBlockers({ hasInventory, sellPlanState } = {}) {
  if (!hasInventory) {
    return ["BUY_GRID_DEPTH_NOT_CONFIGURED"]
  }
  if (sellPlanState?.recoveryPlan) {
    return ["AGGRESSIVE_RECOVERY_SELL_EXECUTION_NOT_IMPLEMENTED"]
  }
  if (sellPlanState?.plans) {
    return ["MAX_PRICE_DROP_FORMULA_UNRESOLVED", "AGGRESSIVE_SELL_EXECUTION_NOT_IMPLEMENTED"]
  }
  return ["SELL_PRICE_FORMULA_UNRESOLVED", "MAX_PRICE_DROP_FORMULA_UNRESOLVED"]
}

function appendModeBlocker({ blockers, modeState } = {}) {
  if (modeState?.blocker) {
    blockers.push(modeState.blocker)
  }
}

function appendSellPlanBlocker({ blockers, sellPlanState, modeState } = {}) {
  const blocker = sellPlanState?.blocker
  if (blocker && blocker !== modeState?.blocker) {
    blockers.push(blocker)
  }
}

function appendSellDustBlocker({ blockers, sellPlanState } = {}) {
  if (sellPlanState?.plans?.some((plan) => plan.quantity === "0")) {
    blockers.push("AGGRESSIVE_SELL_DUST_REQUIRES_COMPLETION")
  }
  if (sellPlanState?.recoveryPlan?.quantity === "0") {
    blockers.push("AGGRESSIVE_RECOVERY_SELL_DUST_REQUIRES_COMPLETION")
  }
}

function appendMakerPriceBlocker({ blockers, hasInventory, pairConfig } = {}) {
  if (!hasInventory && pairConfig.makerPercent !== 0) {
    blockers.push("PRICE_STEP_PERCENTAGE_FORMULA_UNRESOLVED")
  }
}

function createAggressiveBlockers({
  hasInventory,
  pairConfig,
  modeState,
  sellPlanState,
} = {}) {
  const blockers = createBaseAggressiveBlockers({
    hasInventory,
    sellPlanState,
  })
  appendModeBlocker({
    blockers,
    modeState,
  })
  appendSellPlanBlocker({
    blockers,
    sellPlanState,
    modeState,
  })
  appendSellDustBlocker({
    blockers,
    sellPlanState,
  })
  appendMakerPriceBlocker({
    blockers,
    hasInventory,
    pairConfig,
  })
  return Object.freeze(blockers)
}

function createAggressiveModeDetails(modeState) {
  if (!modeState || modeState.blocker) {
    return {}
  }
  return {
    mode: modeState.mode,
    modeThreshold: modeState.threshold,
    activeBuyCostBasis: modeState.activeBuyCostBasis,
    activeBaseQuantity: modeState.activeBaseQuantity,
    enteredRecovery: modeState.enteredRecovery,
    resumedGrid: modeState.resumedGrid,
  }
}

function createAggressiveDecision({
  marketPrice,
  position,
  blockers,
  modeState,
  sellPlanState,
} = {}) {
  const modeDetails = createAggressiveModeDetails(modeState)
  return Object.freeze({
    action: "NO_ACTION",
    strategy: "AGGRESSIVE",
    symbol: marketPrice.symbol,
    reason: "Aggressive order execution is not wired; no order is requested.",
    blockers,
    ...modeDetails,
    ...(sellPlanState?.plans
      ? {
        sellPlans: sellPlanState.plans,
      }
      : {}),
    ...(sellPlanState?.recoveryPlan
      ? {
        recoverySellPlan: sellPlanState.recoveryPlan,
      }
      : {}),
    position: position?.value,
  })
}

/**
 * Evaluate the currently specified Aggressive policy without side effects.
 * Order execution and unresolved grid/recovery rules remain explicit blockers.
 */
export function evaluateAggressiveStrategy({
  marketPrice,
  pairConfig,
  portfolio,
  inventoryBasisLedger,
  marketId,
  currentMode = "GRID",
  recoveryCycleCompleted = false,
  feeRate,
  marketRules,
} = {}) {
  validateAggressiveInputs({
    marketPrice,
    pairConfig,
    portfolio,
  })
  const position = portfolio.getPosition({
    symbol: marketPrice.symbol,
    strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
  })
  const hasInventory = compareDecimal({
    left: position?.baseQuantity.amount ?? "0",
    right: "0",
  }) > 0
  const resolvedMarketId = marketId ?? position?.market.id ?? marketPrice.marketId
  const modeState = resolveAggressiveModeState({
    position,
    marketId: resolvedMarketId,
    pairConfig,
    inventoryBasisLedger,
    currentMode,
    recoveryCycleCompleted,
  })
  const sellPlanState = resolveAggressiveSellPlanState({
    hasInventory,
    marketId: resolvedMarketId,
    pairConfig,
    inventoryBasisLedger,
    modeState,
    feeRate,
    marketRules,
  })
  const blockers = createAggressiveBlockers({
    hasInventory,
    pairConfig,
    modeState,
    sellPlanState,
  })
  return createAggressiveDecision({
    marketPrice,
    position,
    blockers,
    modeState,
    sellPlanState,
  })
}
