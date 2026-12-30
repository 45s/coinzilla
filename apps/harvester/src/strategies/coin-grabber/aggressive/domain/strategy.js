import { compareDecimal, roundDecimalToIncrement } from "@coinzilla/utils"
import { Portfolio } from "../../../../domain/portfolio/portfolio.js"
import { getAggressiveInventorySnapshot } from "./inventory-basis.js"
import { calculateAggressiveSellPlan } from "./sell-plan.js"
import { calculateAggressiveRecoverySellPlan } from "./recovery-sell-plan.js"
import { resolveAggressiveMode } from "./resolve-mode.js"
import { createAggressiveGridBuyPlan } from "./grid-buy-plan.js"
import { StrategyId } from "../../../../shared/domain/strategy-ids.js"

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
    pairConfig.investmentLimit === undefined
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

const AGGRESSIVE_BLOCKER_REASONS = Object.freeze({
  AGGRESSIVE_MARKET_ID_REQUIRED: "the market identity is missing, so inventory basis cannot be scoped",
  AGGRESSIVE_INVENTORY_BASIS_REQUIRED: "active Position inventory has no verified per-fill cost basis",
  AGGRESSIVE_INVENTORY_BASIS_RECONCILIATION_REQUIRED: "the inventory-ledger quantity does not match the active Position quantity",
  AGGRESSIVE_INVENTORY_EMPTY: "recovery planning has no positive active inventory",
  AGGRESSIVE_RECOVERY_INVENTORY_EMPTY: "recovery planning has no positive active inventory",
  AGGRESSIVE_SELL_PLAN_INPUTS_REQUIRED: "the SELL planner is missing market rules, fee inputs, or inventory-basis data",
  AGGRESSIVE_GRID_SELL_ORDER_ALLOCATION_REQUIRED: "an active grid SELL has no originating inventory-lot identity",
  AGGRESSIVE_GRID_SELL_COVERAGE_CONFLICT: "multiple active SELL orders claim the same inventory lot",
  AGGRESSIVE_GRID_SELL_ORDER_ORIGINATING_LOT_MISSING: "an active grid SELL references a lot absent from the inventory-basis ledger",
  AGGRESSIVE_GRID_SELL_COVERAGE_RECONCILIATION_REQUIRED: "an active grid SELL does not cover its lot's required quantity and price",
  AGGRESSIVE_GRID_STATE_REQUIRED: "the grid state is unavailable because gridAnchorPrice, reservedQuote, or occupiedLevels is missing",
  AGGRESSIVE_GRID_CONFIGURATION_REQUIRED: "priceStepPercent, orderQuantity, or investment is missing from the grid configuration",
  AGGRESSIVE_GRID_MARKET_RULES_REQUIRED: "the fee rate or normalized exchange market rules are unavailable",
  AGGRESSIVE_GRID_RESERVATION_STATE_UNCERTAIN: "the grid reservation state is not authoritatively reconciled",
  AGGRESSIVE_GRID_BUDGET_RECONCILIATION_REQUIRED: "active cost basis plus reserved quote exceeds the configured investment budget",
  AGGRESSIVE_GRID_ORDER_QUANTITY_BELOW_MINIMUM: "configured BUY quantity rounds below the exchange minimum quantity",
  AGGRESSIVE_RECOVERY_SELL_EXECUTION_NOT_IMPLEMENTED: "a recovery SELL plan exists but no recovery SELL execution route is implemented",
  AGGRESSIVE_RECOVERY_PLAN_UNAVAILABLE: "the recovery SELL planner could not produce a valid plan",
  AGGRESSIVE_BUY_EXECUTION_NOT_IMPLEMENTED: "grid BUY plans exist but no grid BUY execution route is implemented",
  AGGRESSIVE_SELL_DUST_REQUIRES_COMPLETION: "one or more per-lot grid SELL plans round to zero executable quantity",
  AGGRESSIVE_RECOVERY_SELL_DUST_REQUIRES_COMPLETION: "the recovery SELL plan rounds to zero executable quantity",
})

function appendAggressiveDecisionValue({ values, name, value } = {}) {
  if (value !== undefined && value !== null) {
    values.push(`${name}=${value}`)
  }
}

function getAggressiveDecisionContext({ marketPrice, modeState, buyPlanState, sellPlanState } = {}) {
  const values = []
  appendAggressiveDecisionValue({
    values,
    name: "marketPrice",
    value: marketPrice?.price,
  })
  appendAggressiveDecisionValue({
    values,
    name: "mode",
    value: modeState?.mode,
  })
  appendAggressiveDecisionValue({
    values,
    name: "reservedQuote",
    value: buyPlanState?.totalReservedQuote,
  })
  appendAggressiveDecisionValue({
    values,
    name: "remainingQuoteBudget",
    value: buyPlanState?.remainingBudget,
  })
  appendAggressiveDecisionValue({
    values,
    name: "sellableQuantity",
    value: sellPlanState?.coverage?.sellableQuantity,
  })
  return values.length > 0 ? ` Current decision inputs: ${values.join(", ")}.` : ""
}

function getAggressiveDecisionReason({
  blockers,
  buyPlanState,
  sellPlanState,
  marketPrice,
  modeState,
} = {}) {
  const context = getAggressiveDecisionContext({
    marketPrice,
    modeState,
    buyPlanState,
    sellPlanState,
  })
  if (blockers.length > 0) {
    const blockerReason = blockers.map((blocker) =>
      `${blocker}: ${AGGRESSIVE_BLOCKER_REASONS[blocker] ?? "the strategy reported an unresolved blocker"}`).join("; ")
    return `No order was submitted because ${blockerReason}.${context}`
  }
  const buyPlanCount = buyPlanState?.orders?.length ?? 0
  const sellPlanCount = sellPlanState?.plans?.length ?? 0
  const recoveryPlanReady = Boolean(sellPlanState?.recoveryPlan)
  if (buyPlanCount + sellPlanCount > 0 || recoveryPlanReady) {
    return `Order plans are ready because the applicable inventory, grid, budget, profitability and exchange-filter checks passed (BUY plans=${buyPlanCount}, SELL plans=${sellPlanCount}, recovery SELL plan ready=${recoveryPlanReady}). This policy returns plans for controlled execution.${context}`
  }
  const skippedReasons = [...new Set((buyPlanState?.skippedLevels ?? []).map(({ reason }) => reason))]
  const skippedDescriptions = skippedReasons.map((reason) => {
    const descriptions = {
      OCCUPIED: "all candidate grid levels already have owned BUY orders",
      MIN_NOTIONAL: "the next grid level is below exchange minimum notional",
      BUDGET_LIMIT: "remaining investment budget cannot cover the next grid level",
    }
    return descriptions[reason] ?? `grid planning skipped a level for ${reason}`
  })
  if (skippedDescriptions.length > 0) {
    return `No BUY or SELL plan is eligible because ${skippedDescriptions.join("; ")} and no uncovered sellable inventory remains.${context}`
  }
  return `No BUY or SELL plan is eligible because no uncovered grid level or sellable inventory is available at the current market state.${context}`
}

function getAggressiveDecisionReasonCode({ blockers, buyPlanState, sellPlanState } = {}) {
  if (blockers.length > 0) {
    return blockers[0]
  }
  if ((buyPlanState?.orders?.length ?? 0) > 0 ||
      (sellPlanState?.plans?.length ?? 0) > 0 ||
      Boolean(sellPlanState?.recoveryPlan)) {
    return "ORDER_PLANS_READY"
  }
  return "NO_EXECUTABLE_INTENT"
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
    reasonCode: getAggressiveDecisionReasonCode({
      blockers,
      buyPlanState,
      sellPlanState,
    }),
    reason: `REASON: ${getAggressiveDecisionReason({
      blockers,
      buyPlanState,
      sellPlanState,
      marketPrice,
      modeState,
    })}`,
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
