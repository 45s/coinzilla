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
    symbol: marketPrice?.symbol ?? null,
    price: marketPrice?.price ?? null,
    timestamp: marketPrice?.timestamp ?? null,
    sequence: marketPrice?.sequence ?? null,
    source: marketPrice?.source ?? null,
    eventId: marketPrice?.eventId ?? null,
  }
}

function createPairSizingDiagnostic({ pairConfig } = {}) {
  return {
    orderQuantity: pairConfig?.orderQuantity ?? null,
    sellQuantity: pairConfig?.sellQuantity ?? null,
    priceStepPercent: pairConfig?.priceStepPercent ?? null,
    investment: pairConfig?.investment ?? null,
    keepQuantity: pairConfig?.keepQuantity ?? null,
  }
}

function createPairFeeDiagnostic({ pairConfig } = {}) {
  return {
    minProfit: pairConfig?.minProfit ?? null,
    makerPercent: pairConfig?.makerPercent ?? null,
    takerPercent: pairConfig?.takerPercent ?? null,
    enableVolatilityProtection: pairConfig?.enableVolatilityProtection ?? null,
  }
}

function createPairOrderPolicyDiagnostic({ pairConfig } = {}) {
  return {
    externalOrdersPolicy: pairConfig?.externalOrdersPolicy ?? null,
    externalOrdersPolicyConfigured: typeof pairConfig?.externalOrdersPolicy === "string",
  }
}

export function createPairConfigInputDiagnostic({ pairConfig } = {}) {
  return {
    ...createPairSizingDiagnostic({ pairConfig }),
    ...createPairFeeDiagnostic({ pairConfig }),
    ...createPairOrderPolicyDiagnostic({ pairConfig }),
  }
}

export function createMarketMetadataInputDiagnostic({ marketMetadata } = {}) {
  return {
    supportedOrderTypes: Array.isArray(marketMetadata?.supportedOrderTypes)
      ? marketMetadata.supportedOrderTypes
      : [],
    supportedOrderTypesValid: Array.isArray(marketMetadata?.supportedOrderTypes),
    supportedOrderTypeCount: Array.isArray(marketMetadata?.supportedOrderTypes)
      ? marketMetadata.supportedOrderTypes.length
      : 0,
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
    reason: decision.explanation ?? decision.reason ?? null,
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
    buyAdmissionBlockedReason: resolveBuyAdmissionBlockedReason(snapshot),
    sellAdmissionBlockedReason: resolveSellAdmissionBlockedReason(snapshot),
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

function createValidatedStopStateDiagnostic(snapshot) {
  const decision = snapshot.stopState?.decision ?? {}
  const reason = snapshot.stopState?.status === "STOPPED"
    ? decision.explanation ??
      decision.reason ??
      "The durable LPR STOP state blocks new BUY spending."
    : null
  return {
    status: snapshot.stopState?.status ?? null,
    reasonCode: decision.reasonCode ?? null,
    reason: reason ?? null,
  }
}

function createSellEligibilityDiagnostic(sellEligibility) {
  const eligibility = typeof sellEligibility === "object"
    ? sellEligibility
    : { eligible: sellEligibility === true }
  return {
    sellEligibility: eligibility.eligible,
    sellEligibilityReason: eligibility.reason ?? null,
    sellEligibilityFailedGates: eligibility.failedGates ?? [],
  }
}

export function createValidatedTransitionSnapshotDiagnostic({ snapshot, sellEligibility } = {}) {
  return {
    activeOrderCount: snapshot.activeOrders.length,
    cycleState: createCycleStateDiagnostic({
      cycleState: snapshot.cycleState,
    }),
    recoveryPosition: createRecoveryPositionDiagnostic({
      recoveryPosition: snapshot.recoveryPosition,
    }),
    planInput: createPlanInputDiagnostic({
      planInput: snapshot.planInput,
    }),
    pendingBuyCommitment: snapshot.pendingBuyCommitment ?? null,
    activeOrders: createActiveOrderDiagnostics({
      activeOrders: snapshot.activeOrders,
    }),
    stopState: createValidatedStopStateDiagnostic(snapshot),
    readiness: createSnapshotReadinessDiagnostic({ snapshot }),
    ...createSellEligibilityDiagnostic(sellEligibility),
    gates: createTransitionSnapshotDiagnostic({ snapshot }),
  }
}

export function createCanonicalMarketInputDiagnostic({ marketMetadata } = {}) {
  const market = marketMetadata?.market ?? {}
  const baseAsset = market.baseAsset ?? {}
  const quoteAsset = market.quoteAsset ?? {}
  return {
    symbol: market.symbol ?? null,
    marketId: market.id ?? null,
    baseAssetId: baseAsset.id ?? null,
    quoteAssetId: quoteAsset.id ?? null,
    orderType: marketMetadata?.orderType ?? null,
  }
}

export function createTradingRuleCollectionDiagnostic({ marketMetadata } = {}) {
  const constraints = marketMetadata?.tradingRules?.constraints
  return {
    tradingRules: createTradingRuleDiagnostics({ marketMetadata }) ?? [],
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
    reason: stopState.status === "STOPPED"
      ? stopDecision.explanation ??
        stopDecision.reason ??
        "The durable LPR STOP state blocks new BUY spending."
      : null,
  }
}

function readOptionalBoolean(value) {
  return typeof value === "boolean" ? value : null
}

function resolveBuyAdmissionBlockedReason(snapshot) {
  if (snapshot?.buyAdmissionBlockedReason) {
    return snapshot.buyAdmissionBlockedReason
  }
  if (snapshot?.buyAdmissionReason) {
    return snapshot.buyAdmissionReason
  }
  const stopReason = snapshot?.stopState?.decision?.explanation
  if (snapshot?.stopState?.status === "STOPPED" && stopReason) {
    return stopReason
  }
  if (snapshot?.buyAdmissionBlocked !== true) {
    return null
  }
  return snapshot?.stopState?.status === "STOPPED"
    ? "The durable LPR STOP state blocks new BUY spending."
    : "BUY admission is blocked, but the LPR STOP workflow did not provide a reason."
}

function resolveSellAdmissionBlockedReason(snapshot) {
  if (snapshot?.sellAdmissionBlockedReason) {
    return snapshot.sellAdmissionBlockedReason
  }
  if (snapshot?.sellAdmissionBlocked !== true) {
    return null
  }
  if (snapshot?.stopState?.status === "STOPPED") {
    return "The durable LPR STOP state has not verified SELL admission."
  }
  return "SELL admission is blocked, but the LPR STOP workflow did not provide a reason."
}

function createSnapshotReadinessFlags({ snapshot } = {}) {
  return {
    strategyStopped: snapshot?.strategyStopped ?? null,
    buyAdmissionBlocked: readOptionalBoolean(snapshot?.buyAdmissionBlocked),
    buyAdmissionBlockedReason: resolveBuyAdmissionBlockedReason(snapshot),
    sellAdmissionBlocked: readOptionalBoolean(snapshot?.sellAdmissionBlocked),
    sellAdmissionBlockedReason: resolveSellAdmissionBlockedReason(snapshot),
    marketPaused: snapshot?.marketPaused ?? null,
    reconciliationComplete: snapshot?.reconciliationComplete ?? null,
  }
}

function createSnapshotReconciliationFlags({ snapshot } = {}) {
  return {
    openOrdersReconciled: snapshot?.openOrdersReconciled ?? null,
    blockingOpenOrdersPresent: snapshot?.blockingOpenOrdersPresent ?? null,
    marketPriceFresh: snapshot?.marketPriceFresh ?? null,
    requiresReconciliation: snapshot?.requiresReconciliation ?? null,
    safetyHaltRequired: snapshot?.safetyHaltRequired ?? null,
    accountingFailed: snapshot?.accountingFailed ?? null,
  }
}

function createSnapshotBlockerLists({ snapshot } = {}) {
  return {
    reconciliationBlockers: snapshot?.reconciliationBlockers ?? [],
    readinessBlockers: snapshot?.readinessBlockers ?? [],
  }
}

function createSnapshotReconciliationDiagnostic({ snapshot } = {}) {
  return {
    ...createSnapshotReconciliationFlags({ snapshot }),
    ...createSnapshotBlockerLists({ snapshot }),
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
    invested: legacyPosition.invested ?? null,
    quantity: legacyPosition.quantity ?? null,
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

