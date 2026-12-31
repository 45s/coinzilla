import { compareDecimal, roundDecimalToIncrement } from "@coinzilla/utils"
import { Portfolio } from "../../../../domain/portfolio/portfolio.js"
import { getAggressiveInventorySnapshot } from "./inventory-basis.js"
import { calculateAggressiveSellPlan } from "./sell-plan.js"
import { calculateAggressiveRecoverySellPlan } from "./recovery-sell-plan.js"
import { resolveAggressiveMode } from "./resolve-mode.js"
import { createAggressiveGridBuyPlan } from "./grid-buy-plan.js"
import { StrategyId } from "../../../../shared/domain/strategy-ids.js"
import { createAggressiveBlockers, createAggressiveDecision } from "./decision.js"
import { AGGRESSIVE_ORDER_TYPES, resolveAggressiveFeeRate } from "./fee-rate.js"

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
  if (pairConfig.investmentLimit === undefined) {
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
    investmentBudget: pairConfig.investmentLimit,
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
  if (!inventoryBasisLedger || !marketId) {
    return {
      blocker: "AGGRESSIVE_SELL_PLAN_INPUTS_REQUIRED",
    }
  }
  if (feeRate === undefined) {
    return {
      blocker: "AGGRESSIVE_FEE_CONFIGURATION_REQUIRED",
    }
  }
  if (!hasSellPlanInputs({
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
    pairConfig.investmentLimit === undefined
  ) {
    return "AGGRESSIVE_GRID_CONFIGURATION_REQUIRED"
  }
  if (feeRate === undefined) {
    return "AGGRESSIVE_FEE_CONFIGURATION_REQUIRED"
  }
  if (!marketRules || typeof marketRules !== "object") {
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
  marketRules,
  gridState,
  activeSellOrders = [],
} = {}) {
  validateAggressiveInputs({
    marketPrice,
    pairConfig,
    portfolio,
  })
  const feeRate = pairConfig.fees === undefined
    ? undefined
    : resolveAggressiveFeeRate({
      fees: pairConfig.fees,
      orderType: AGGRESSIVE_ORDER_TYPES.LIMIT,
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
