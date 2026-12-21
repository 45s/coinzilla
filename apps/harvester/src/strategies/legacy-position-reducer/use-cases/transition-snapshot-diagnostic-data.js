import { assertDecimalString, compareDecimal } from "@coinzilla/utils"
import { StrategyId } from "../../../shared/domain/strategy-ids.js"

export function createActiveOrderDiagnostic({ order } = {}) {
  if (!order || typeof order !== "object" || Array.isArray(order)) {
    return {
      invalidEntry: true,
      entryType: Array.isArray(order) ? "array" : typeof order,
    }
  }
  const market = order.market ?? {}
  const ownership = order.ownership ?? {}
  const limitPrice = order.limitPrice ?? {}
  const originalQuantity = order.originalQuantity ?? {}
  const executedQuantity = order.executedQuantity ?? {}
  return {
    invalidEntry: false,
    entryType: "object",
    clientOrderId: order.clientOrderId,
    brokerOrderId: order.brokerOrderId,
    symbol: market.symbol,
    marketId: market.id,
    side: order.side,
    status: order.status,
    type: order.type,
    strategyId: ownership.strategyId,
    positionId: ownership.positionId,
    cycleId: ownership.cycleId,
    purpose: ownership.purpose,
    price: limitPrice.amount ?? order.price,
    quantity: originalQuantity.amount ?? order.quantity,
    executedQuantity: executedQuantity.amount ?? order.executedQuantity,
  }
}

export function createActiveOrderDiagnostics({ activeOrders } = {}) {
  if (!Array.isArray(activeOrders)) {
    return undefined
  }
  return activeOrders.map((order) => createActiveOrderDiagnostic({ order }))
}

export function createTradingRuleDiagnostics({ marketMetadata } = {}) {
  const constraints = marketMetadata?.tradingRules?.constraints
  if (!Array.isArray(constraints)) {
    return undefined
  }
  return constraints.map((rule) => ({
    invalidEntry: !rule || typeof rule !== "object" || Array.isArray(rule),
    entryType: Array.isArray(rule) ? "array" : typeof rule,
    type: rule?.type,
    status: rule?.status,
    amount: rule?.value?.amount,
  }))
}

export function createMarketPriceInputDiagnostic({ marketPrice } = {}) {
  return {
    symbol: marketPrice?.symbol,
    price: marketPrice?.price,
    timestamp: marketPrice?.timestamp,
    sequence: marketPrice?.sequence,
    source: marketPrice?.source,
    eventId: marketPrice?.eventId,
  }
}

export function createPairConfigInputDiagnostic({ pairConfig } = {}) {
  return {
    orderQuantity: pairConfig?.orderQuantity,
    sellQuantity: pairConfig?.sellQuantity,
    priceStepPercent: pairConfig?.priceStepPercent,
    investment: pairConfig?.investment,
    minProfit: pairConfig?.minProfit,
    makerPercent: pairConfig?.makerPercent,
    takerPercent: pairConfig?.takerPercent,
    keepQuantity: pairConfig?.keepQuantity,
    externalOrdersPolicy: pairConfig?.externalOrdersPolicy,
    enableVolatilityProtection: pairConfig?.enableVolatilityProtection,
  }
}

export function createMarketMetadataInputDiagnostic({ marketMetadata } = {}) {
  return {
    supportedOrderTypes: marketMetadata?.supportedOrderTypes,
    marketMetadata: createCanonicalMarketInputDiagnostic({ marketMetadata }),
    ...createTradingRuleCollectionDiagnostic({ marketMetadata }),
  }
}

export function createSnapshotAccountingDiagnostic({ snapshot } = {}) {
  return {
    recoveryPosition: createRecoveryPositionDiagnostic({
      recoveryPosition: snapshot?.recoveryPosition,
    }),
    planInput: createPlanInputDiagnostic({
      planInput: snapshot?.planInput,
    }),
    cumulativeNetSellProceeds: snapshot?.cumulativeNetSellProceeds ?? null,
    pendingBuyCommitment: snapshot?.pendingBuyCommitment ?? null,
    lastBuyPrice: snapshot?.lastBuyPrice ?? null,
  }
}

function createPreviousDecisionDiagnostic({ previousDecision } = {}) {
  if (!previousDecision) {
    return null
  }
  const decision = previousDecision.decision ?? previousDecision
  return {
    outcome: decision.outcome,
    reasonCode: decision.reasonCode,
    explanation: decision.explanation,
  }
}

export function createSnapshotLifecycleDiagnostic({ snapshot } = {}) {
  return {
    cycleState: createCycleStateDiagnostic({
      cycleState: snapshot?.cycleState,
    }),
    previousDecision: createPreviousDecisionDiagnostic({
      previousDecision: snapshot?.previousDecision,
    }),
    stopState: createSnapshotStopDiagnostic({ snapshot }),
    readiness: createSnapshotReadinessDiagnostic({ snapshot }),
    gates: createTransitionSnapshotDiagnostic({
      snapshot: snapshot ?? {},
    }),
  }
}

export function createSnapshotOrderDiagnostic({ snapshot } = {}) {
  const activeOrders = snapshot?.activeOrders
  return {
    activeOrders: createActiveOrderDiagnostics({ activeOrders }),
    activeOrdersValid: Array.isArray(activeOrders),
    activeOrderCount: Array.isArray(activeOrders) ? activeOrders.length : null,
  }
}

export function createCycleStateDiagnostic({ cycleState } = {}) {
  if (!cycleState) {
    return null
  }
  return {
    cycleId: cycleState.cycleId,
    positionId: cycleState.positionId,
    status: cycleState.status,
    sellOrderClientOrderId: cycleState.sellOrderClientOrderId,
    sellOrderBrokerOrderId: cycleState.sellOrderBrokerOrderId,
    profitabilityEligible: cycleState.profitabilityEligible,
  }
}

export function createRecoveryPositionDiagnostic({ recoveryPosition } = {}) {
  if (!recoveryPosition) {
    return null
  }
  return {
    positionId: recoveryPosition.positionId,
    asset: recoveryPosition.asset,
    quantity: recoveryPosition.quantity,
    spent: recoveryPosition.spent,
    quoteNetCashFlow: recoveryPosition.quoteNetCashFlow,
    averageBuyPrice: recoveryPosition.averageBuyPrice,
  }
}

export function createPlanInputDiagnostic({ planInput } = {}) {
  if (!planInput) {
    return null
  }
  return {
    quantity: planInput.quantity,
    spent: planInput.spent,
    quoteNetCashFlow: planInput.quoteNetCashFlow,
    averageBuyPrice: planInput.averageBuyPrice,
    currentPrice: planInput.currentPrice,
    targetPrice: planInput.targetPrice,
    minPrice: planInput.minPrice,
    expectedQuote: planInput.expectedQuote,
    expectedProfit: planInput.expectedProfit,
    profit: planInput.profit,
    profitPercent: planInput.profitPercent,
    recoveryQuantity: planInput.recoveryQuantity,
    configuredLegacyQuantity: planInput.configuredLegacyQuantity,
    legacyRemainingQuantity: planInput.legacyRemainingQuantity,
    verifiedUnreservedLegacyQuantity: planInput.verifiedUnreservedLegacyQuantity,
    recoveryCostBasis: planInput.recoveryCostBasis,
    legacyAverageCost: planInput.legacyAverageCost,
    thirdAssetFeeQuoteValue: planInput.thirdAssetFeeQuoteValue,
    cumulativeNetSellProceeds: planInput.cumulativeNetSellProceeds,
    pendingBuyCommitment: planInput.pendingBuyCommitment,
  }
}

function hasRecoveryInventoryForDiagnostic({ recoveryPosition } = {}) {
  if (recoveryPosition === undefined || recoveryPosition === null) {
    return false
  }
  assertDecimalString({
    value: recoveryPosition.quantity,
    field: "recoveryPosition.quantity",
  })
  return compareDecimal({
    left: recoveryPosition.quantity,
    right: "0",
  }) > 0
}

export function createTransitionSnapshotDiagnostic({ snapshot } = {}) {
  const activeOrdersValid = Array.isArray(snapshot.activeOrders)
  const activeOrders = activeOrdersValid ? snapshot.activeOrders : []
  const partiallyFilledRecoveryBuyCount = activeOrders.filter((order) =>
    order?.side === "BUY" &&
    order.ownership?.strategyId === StrategyId.LEGACY_POSITION_REDUCER &&
    order.status === "PARTIALLY_FILLED").length
  const hasBlockingActiveOrders = !activeOrdersValid || activeOrders.some((order) =>
    order?.side !== "BUY" ||
    order.ownership?.strategyId !== StrategyId.LEGACY_POSITION_REDUCER ||
    order.status !== "PARTIALLY_FILLED")
  let recoveryInventoryPresent = false
  let recoveryInventoryValidationFailed = false
  try {
    recoveryInventoryPresent = hasRecoveryInventoryForDiagnostic({
      recoveryPosition: snapshot.recoveryPosition,
    })
  } catch {
    recoveryInventoryValidationFailed = true
  }
  return {
    activeOrdersValid,
    activeOrderCount: activeOrdersValid ? activeOrders.length : null,
    hasBlockingActiveOrders,
    partiallyFilledRecoveryBuyCount,
    cycleAccumulating: snapshot.cycleState?.status === "ACCUMULATING",
    strategyRunning: snapshot.strategyStopped === false,
    buyAdmissionBlocked: snapshot.buyAdmissionBlocked === true,
    buyAdmissionOpen: snapshot.buyAdmissionBlocked === false,
    sellAdmissionBlocked: snapshot.sellAdmissionBlocked === true,
    sellAdmissionOpen: snapshot.sellAdmissionBlocked === false,
    stopStateStatus: snapshot.stopState?.status ?? null,
    marketUnpaused: snapshot.marketPaused === false,
    reconciliationComplete: snapshot.reconciliationComplete === true,
    recoveryInventoryPresent,
    recoveryInventoryValidationFailed,
  }
}

export function createRawTransitionSnapshotDiagnostic({ input, snapshot } = {}) {
  return {
    marketPrice: createMarketPriceInputDiagnostic({
      marketPrice: input?.marketPrice,
    }),
    pairConfig: createPairConfigInputDiagnostic({
      pairConfig: input?.pairConfig,
    }),
    legacyPosition: {
      invested: input?.pairConfig?.legacyPosition?.invested,
      quantity: input?.pairConfig?.legacyPosition?.quantity,
    },
    ...createMarketMetadataInputDiagnostic({
      marketMetadata: input?.marketMetadata,
    }),
    ...createSnapshotAccountingDiagnostic({ snapshot }),
    ...createSnapshotLifecycleDiagnostic({ snapshot }),
    ...createSnapshotOrderDiagnostic({ snapshot }),
  }
}

export function createValidatedTransitionSnapshotDiagnostic({ snapshot, sellEligibility } = {}) {
  return {
    activeOrderCount: snapshot.activeOrders.length,
    cycleState: createCycleStateDiagnostic({ cycleState: snapshot.cycleState }),
    recoveryPosition: createRecoveryPositionDiagnostic({ recoveryPosition: snapshot.recoveryPosition }),
    planInput: createPlanInputDiagnostic({ planInput: snapshot.planInput }),
    pendingBuyCommitment: snapshot.pendingBuyCommitment ?? null,
    activeOrders: createActiveOrderDiagnostics({ activeOrders: snapshot.activeOrders }),
    stopState: {
      status: snapshot.stopState?.status ?? null,
      reasonCode: snapshot.stopState?.decision?.reasonCode ?? null,
    },
    readiness: createSnapshotReadinessDiagnostic({ snapshot }),
    sellEligibility,
    gates: createTransitionSnapshotDiagnostic({ snapshot }),
  }
}

export function createCanonicalMarketInputDiagnostic({ marketMetadata } = {}) {
  const market = marketMetadata?.market ?? {}
  const baseAsset = market.baseAsset ?? {}
  const quoteAsset = market.quoteAsset ?? {}
  return {
    symbol: market.symbol,
    marketId: market.id,
    baseAssetId: baseAsset.id,
    quoteAssetId: quoteAsset.id,
    orderType: marketMetadata?.orderType,
  }
}

export function createTradingRuleCollectionDiagnostic({ marketMetadata } = {}) {
  const constraints = marketMetadata?.tradingRules?.constraints
  return {
    tradingRules: createTradingRuleDiagnostics({ marketMetadata }),
    tradingRulesValid: Array.isArray(constraints),
    tradingRuleCount: Array.isArray(constraints) ? constraints.length : 0,
  }
}

export function createSnapshotStopDiagnostic({ snapshot } = {}) {
  const stopState = snapshot?.stopState ?? {}
  const stopDecision = stopState.decision ?? {}
  return {
    status: stopState.status ?? null,
    reasonCode: stopDecision.reasonCode ?? null,
  }
}

function createSnapshotReadinessFlags({ snapshot } = {}) {
  return {
    strategyStopped: snapshot?.strategyStopped,
    buyAdmissionBlocked: snapshot?.buyAdmissionBlocked === true,
    sellAdmissionBlocked: snapshot?.sellAdmissionBlocked,
    marketPaused: snapshot?.marketPaused,
    reconciliationComplete: snapshot?.reconciliationComplete,
  }
}

function createSnapshotReconciliationDiagnostic({ snapshot } = {}) {
  return {
    openOrdersReconciled: snapshot?.openOrdersReconciled,
    blockingOpenOrdersPresent: snapshot?.blockingOpenOrdersPresent,
    marketPriceFresh: snapshot?.marketPriceFresh,
    requiresReconciliation: snapshot?.requiresReconciliation,
    safetyHaltRequired: snapshot?.safetyHaltRequired,
    accountingFailed: snapshot?.accountingFailed,
    reconciliationBlockers: snapshot?.reconciliationBlockers ?? [],
    readinessBlockers: snapshot?.readinessBlockers ?? [],
  }
}

export function createSnapshotReadinessDiagnostic({ snapshot } = {}) {
  return {
    ...createSnapshotReadinessFlags({ snapshot }),
    ...createSnapshotReconciliationDiagnostic({ snapshot }),
  }
}

export function createLegacyPositionInputDiagnostic({ pairConfig } = {}) {
  const legacyPosition = pairConfig?.legacyPosition ?? {}
  return {
    invested: legacyPosition.invested,
    quantity: legacyPosition.quantity,
  }
}

export function createTransitionInputDiagnostic({ input } = {}) {
  return {
    marketPrice: createMarketPriceInputDiagnostic({
      marketPrice: input?.marketPrice,
    }),
    pairConfig: createPairConfigInputDiagnostic({
      pairConfig: input?.pairConfig,
    }),
    legacyPosition: createLegacyPositionInputDiagnostic({
      pairConfig: input?.pairConfig,
    }),
    ...createMarketMetadataInputDiagnostic({
      marketMetadata: input?.marketMetadata,
    }),
  }
}

