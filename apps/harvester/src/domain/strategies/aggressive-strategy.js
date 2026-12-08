import { compareDecimal, roundDecimalToIncrement } from "@coinzilla/utils"
import { Portfolio } from "../portfolio/portfolio.js"
import { getAggressiveInventorySnapshot } from "./aggressive/aggressive-inventory-basis.js"
import { calculateAggressiveSellPlan } from "./aggressive/aggressive-sell-plan.js"
import { calculateAggressiveRecoverySellPlan } from "./aggressive/aggressive-recovery-sell-plan.js"
import { resolveAggressiveMode } from "./aggressive/resolve-aggressive-mode.js"
import { createAggressiveGridBuyPlan } from "./aggressive/aggressive-grid-buy-plan.js"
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

function createSellPlanForLot({ lot, pairConfig, feeRate, marketRules, marketPrice } = {}) {
  const plan = calculateAggressiveSellPlan({
    remainingBaseQuantity: lot.remainingBaseQuantity,
    originalQuoteCost: lot.originalQuoteCost,
    confirmedNetSaleProceeds: lot.confirmedNetSaleProceeds,
    minProfit: String(pairConfig.minProfit),
    feeRate: String(feeRate),
    priceTickSize: marketRules.priceTickSize,
    quantityStepSize: marketRules.quantityStepSize,
  })
  const price = plan.price ?? (compareDecimal({
    left: plan.quantity,
    right: "0",
  }) > 0
    ? roundDecimalToIncrement({
      value: marketPrice,
      increment: marketRules.priceTickSize,
      direction: "up",
    })
    : null)
  return Object.freeze({
    buyFillId: lot.buyFillId,
    ...plan,
    price,
  })
}

function createRecoverySellPlanState({
  modeState,
  marketPrice,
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
    marketPrice,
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

function hasAggressiveGridSellCoverage({ order, requiredPlan } = {}) {
  if (compareDecimal({
    left: requiredPlan.quantity,
    right: "0",
  }) <= 0 ||
      typeof requiredPlan.price !== "string" ||
      typeof order.remainingQuantity?.amount !== "string" ||
      typeof order.limitPrice?.amount !== "string") {
    return false
  }
  return compareDecimal({
    left: order.remainingQuantity.amount,
    right: requiredPlan.quantity,
  }) === 0 && compareDecimal({
    left: order.limitPrice.amount,
    right: requiredPlan.price,
  }) >= 0
}

function resolveAggressiveGridSellCoverage({
  activeLots,
  activeSellOrders = [],
  pairConfig,
  feeRate,
  marketRules,
  marketPrice,
} = {}) {
  const coveredLotIds = new Set()
  const coveredLots = []
  for (const order of activeSellOrders) {
    if (order.purpose !== "GRID_SELL" ||
        typeof order.inventoryLotId !== "string" ||
        !order.inventoryLotId.trim()) {
      return {
        blocker: "AGGRESSIVE_GRID_SELL_ORDER_ALLOCATION_REQUIRED",
      }
    }
    if (coveredLotIds.has(order.inventoryLotId)) {
      return {
        blocker: "AGGRESSIVE_GRID_SELL_COVERAGE_CONFLICT",
      }
    }
    const lot = activeLots.find((item) => item.buyFillId === order.inventoryLotId)
    if (!lot) {
      return {
        blocker: "AGGRESSIVE_GRID_SELL_ORDER_ORIGINATING_LOT_MISSING",
      }
    }
    const requiredPlan = createSellPlanForLot({
      lot,
      pairConfig,
      feeRate,
      marketRules,
      marketPrice,
    })
    if (!hasAggressiveGridSellCoverage({
      order,
      requiredPlan,
    })) {
      return {
        blocker: "AGGRESSIVE_GRID_SELL_COVERAGE_RECONCILIATION_REQUIRED",
      }
    }
    coveredLotIds.add(order.inventoryLotId)
    coveredLots.push(Object.freeze({
      buyFillId: lot.buyFillId,
      lotRemainingBaseQuantity: lot.remainingBaseQuantity,
      orderRemainingQuantity: order.remainingQuantity.amount,
      orderLimitPrice: order.limitPrice.amount,
      requiredQuantity: requiredPlan.quantity,
      requiredPrice: requiredPlan.price,
    }))
  }
  return {
    coveredLotIds,
    coveredLots: Object.freeze(coveredLots),
  }
}

function createGridSellPlanState({
  marketId,
  marketPrice,
  pairConfig,
  inventoryBasisLedger,
  feeRate,
  marketRules,
  activeSellOrders,
} = {}) {
  const activeLots = inventoryBasisLedger.lots.filter((lot) =>
    lot.marketId === marketId &&
    compareDecimal({
      left: lot.remainingBaseQuantity,
      right: "0",
    }) > 0)
  const coverage = resolveAggressiveGridSellCoverage({
    activeLots,
    activeSellOrders,
    pairConfig,
    feeRate,
    marketRules,
    marketPrice,
  })
  if (coverage.blocker) {
    return coverage
  }
  const plans = activeLots
    .filter((lot) => !coverage.coveredLotIds.has(lot.buyFillId))
    .map((lot) => createSellPlanForLot({
      lot,
      pairConfig,
      feeRate,
      marketRules,
      marketPrice,
    }))
  return Object.freeze({
    plans: Object.freeze(plans),
    coverage: coverage.coveredLots,
  })
}

function resolveAggressiveSellPlanState({
  hasInventory,
  marketPrice,
  marketId,
  pairConfig,
  inventoryBasisLedger,
  modeState,
  feeRate,
  marketRules,
  activeSellOrders,
} = {}) {
  if (!hasInventory && modeState?.mode !== "RECOVERY") {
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
    return createRecoverySellPlanState({
      modeState,
      marketPrice,
      pairConfig,
      feeRate,
      marketRules,
    })
  }
  return createGridSellPlanState({
    marketId,
    marketPrice,
    pairConfig,
    inventoryBasisLedger,
    feeRate,
    marketRules,
    activeSellOrders,
  })
}

function createAggressiveBuyPlanBlocker({ blocker } = {}) {
  return Object.freeze({
    orders: Object.freeze([]),
    totalReservedQuote: "0",
    remainingBudget: "0",
    skippedLevels: Object.freeze([]),
    blockers: Object.freeze([blocker]),
  })
}

function createEmptyAggressiveBuyPlanState() {
  return Object.freeze({
    orders: Object.freeze([]),
    totalReservedQuote: "0",
    remainingBudget: "0",
    skippedLevels: Object.freeze([]),
    blockers: Object.freeze([]),
  })
}

function resolveAggressiveGridBuyPlanBlocker({
  gridState,
  pairConfig,
  feeRate,
  marketRules,
} = {}) {
  if (
    !gridState ||
    typeof gridState !== "object" ||
    gridState.gridAnchorPrice === undefined ||
    gridState.reservedQuote === undefined ||
    !Array.isArray(gridState.occupiedLevels)
  ) {
    return "AGGRESSIVE_GRID_STATE_REQUIRED"
  }
  if (
    pairConfig.priceStepPercent === undefined ||
    pairConfig.orderQuantity === undefined ||
    pairConfig.investment === undefined
  ) {
    return "AGGRESSIVE_GRID_CONFIGURATION_REQUIRED"
  }
  if (feeRate === undefined || !marketRules || typeof marketRules !== "object") {
    return "AGGRESSIVE_GRID_MARKET_RULES_REQUIRED"
  }
  return undefined
}

function resolveAggressiveBuyPlanState({
  modeState,
  gridState,
  pairConfig,
  feeRate,
  marketRules,
} = {}) {
  if (!modeState) {
    return createAggressiveBuyPlanBlocker({
      blocker: "AGGRESSIVE_GRID_STATE_REQUIRED",
    })
  }
  if (modeState.blocker) {
    return createAggressiveBuyPlanBlocker({
      blocker: modeState.blocker,
    })
  }
  if (modeState.mode === "RECOVERY") {
    return createEmptyAggressiveBuyPlanState()
  }
  const blocker = resolveAggressiveGridBuyPlanBlocker({
    gridState,
    pairConfig,
    feeRate,
    marketRules,
  })
  if (blocker) {
    return createAggressiveBuyPlanBlocker({
      blocker,
    })
  }
  return createAggressiveGridBuyPlan({
    mode: modeState.mode,
    gridAnchorPrice: gridState.gridAnchorPrice,
    pairConfig,
    activeBuyCostBasis: modeState.activeBuyCostBasis,
    reservedQuote: gridState.reservedQuote,
    reservationStateComplete: gridState.reservationStateComplete,
    occupiedLevels: gridState.occupiedLevels,
    feeRate,
    marketRules,
  })
}

function createNoModeAggressiveBlockers({
  buyPlanState,
} = {}) {
  return [...(buyPlanState?.blockers ?? ["AGGRESSIVE_GRID_STATE_REQUIRED"])]
}

function createRecoveryModeAggressiveBlockers({ sellPlanState } = {}) {
  return [
    sellPlanState?.recoveryPlan
      ? "AGGRESSIVE_RECOVERY_SELL_EXECUTION_NOT_IMPLEMENTED"
      : "AGGRESSIVE_RECOVERY_PLAN_UNAVAILABLE",
  ]
}

function createGridModeAggressiveBlockers({ buyPlanState } = {}) {
  const blockers = [...(buyPlanState?.blockers ?? [])]
  if (buyPlanState?.orders?.length) {
    blockers.push("AGGRESSIVE_BUY_EXECUTION_NOT_IMPLEMENTED")
  }
  return blockers
}

function createBaseAggressiveBlockers({
  hasInventory,
  modeState,
  sellPlanState,
  buyPlanState,
} = {}) {
  if (modeState?.blocker) {
    return []
  }
  if (!modeState) {
    return createNoModeAggressiveBlockers({
      hasInventory,
      buyPlanState,
    })
  }
  if (modeState.mode === "RECOVERY") {
    return createRecoveryModeAggressiveBlockers({
      sellPlanState,
    })
  }
  return createGridModeAggressiveBlockers({
    hasInventory,
    sellPlanState,
    buyPlanState,
  })
}

function appendModeBlocker({ blockers, modeState } = {}) {
  if (modeState?.blocker) {
    blockers.push(modeState.blocker)
  }
}

function appendSellPlanBlocker({
  blockers,
  sellPlanState,
  modeState,
  hasInventory,
} = {}) {
  const blocker = sellPlanState?.blocker
  const emptyInventory = blocker === "AGGRESSIVE_INVENTORY_EMPTY" && !hasInventory
  if (blocker && blocker !== modeState?.blocker && !emptyInventory) {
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

function createAggressiveBlockers({
  hasInventory,
  modeState,
  sellPlanState,
  buyPlanState,
} = {}) {
  const blockers = createBaseAggressiveBlockers({
    hasInventory,
    modeState,
    sellPlanState,
    buyPlanState,
  })
  appendModeBlocker({
    blockers,
    modeState,
  })
  appendSellPlanBlocker({
    blockers,
    sellPlanState,
    modeState,
    hasInventory,
  })
  appendSellDustBlocker({
    blockers,
    sellPlanState,
  })
  return Object.freeze([...new Set(blockers)])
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
  buyPlanState,
} = {}) {
  const modeDetails = createAggressiveModeDetails(modeState)
  return Object.freeze({
    action: "NO_ACTION",
    strategy: "AGGRESSIVE",
    symbol: marketPrice.symbol,
    reason: "Aggressive grid BUY and per-lot SELL plans are ready for controlled execution.",
    blockers,
    ...modeDetails,
    ...(buyPlanState
      ? {
        buyPlans: buyPlanState.orders,
        buyPlanSummary: Object.freeze({
          totalReservedQuote: buyPlanState.totalReservedQuote,
          remainingBudget: buyPlanState.remainingBudget,
          skippedLevels: buyPlanState.skippedLevels,
        }),
      }
      : {}),
    ...(sellPlanState?.plans
      ? {
        sellPlans: sellPlanState.plans,
        sellCoverage: sellPlanState.coverage,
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

function resolveAggressivePlanState({
  marketPrice,
  position,
  pairConfig,
  inventoryBasisLedger,
  marketId,
  currentMode,
  recoveryCycleCompleted,
  feeRate,
  marketRules,
  gridState,
  activeSellOrders,
} = {}) {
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
    hasInventory: compareDecimal({
      left: position?.baseQuantity.amount ?? "0",
      right: "0",
    }) > 0,
    marketPrice: marketPrice.price,
    marketId: resolvedMarketId,
    pairConfig,
    inventoryBasisLedger,
    modeState,
    feeRate,
    marketRules,
    activeSellOrders,
  })
  const buyPlanState = resolveAggressiveBuyPlanState({
    modeState,
    gridState,
    pairConfig,
    feeRate,
    marketRules,
  })
  return {
    modeState,
    sellPlanState,
    buyPlanState,
  }
}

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
  gridState,
  activeSellOrders = [],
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
  const planState = resolveAggressivePlanState({
    marketPrice,
    position,
    pairConfig,
    inventoryBasisLedger,
    marketId,
    currentMode,
    recoveryCycleCompleted,
    feeRate,
    marketRules,
    gridState,
    activeSellOrders,
  })
  const blockers = createAggressiveBlockers({
    hasInventory,
    modeState: planState.modeState,
    sellPlanState: planState.sellPlanState,
    buyPlanState: planState.buyPlanState,
  })
  return createAggressiveDecision({
    marketPrice,
    position,
    blockers,
    modeState: planState.modeState,
    sellPlanState: planState.sellPlanState,
    buyPlanState: planState.buyPlanState,
  })
}
