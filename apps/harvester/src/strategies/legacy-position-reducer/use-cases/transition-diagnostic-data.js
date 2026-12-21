import { assertDecimalString, compareDecimal } from "@coinzilla/utils"
import { StrategyId } from "../../../shared/domain/strategy-ids.js"

export function createOrderActionDiagnostic({ action } = {}) {
  if (!action) {
    return null
  }
  return {
    strategyId: action.strategyId,
    side: action.side,
    purpose: action.purpose,
    type: action.type,
    quantity: action.quantity,
    price: action.price,
    plannedPrice: action.plan?.price,
    positionId: action.positionId,
    cycleId: action.cycleId,
  }
}

export function createOrderIntentDiagnostic({ orderIntent } = {}) {
  if (!orderIntent) {
    return null
  }
  return {
    side: orderIntent.side,
    type: orderIntent.type,
    quantity: orderIntent.quantity,
    plannedPrice: orderIntent.plan?.price,
  }
}

export function createPolicyDecisionDiagnostic({ decision } = {}) {
  const policyDecision = decision?.decision ?? decision ?? {}
  const orderIntent = createOrderIntentDiagnostic({ orderIntent: decision?.orderIntent })
  const action = createOrderActionDiagnostic({ action: decision?.action })
  return {
    outcome: policyDecision.outcome,
    reasonCode: policyDecision.reasonCode,
    explanation: policyDecision.explanation,
    ...(orderIntent ? { orderIntent } : {}),
    ...(action ? { action } : {}),
  }
}

export function createPolicyFailureDiagnostic({ failure } = {}) {
  if (!failure) {
    return undefined
  }
  const { cause } = failure
  return {
    name: failure.name,
    code: failure.code,
    message: failure.message,
    stack: failure.stack,
    ...(cause ? {
      cause: {
        name: cause.name,
        code: cause.code,
        message: cause.message,
        stack: cause.stack,
      },
    } : {}),
  }
}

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

export function createSnapshotLifecycleDiagnostic({ snapshot, hasRecoveryInventory } = {}) {
  return {
    cycleState: createCycleStateDiagnostic({
      cycleState: snapshot?.cycleState,
    }),
    previousDecision: createPolicyDecisionDiagnostic({
      decision: snapshot?.previousDecision,
    }),
    stopState: createSnapshotStopDiagnostic({ snapshot }),
    readiness: createSnapshotReadinessDiagnostic({ snapshot }),
    gates: createTransitionSnapshotDiagnostic({
      snapshot: snapshot ?? {},
      hasRecoveryInventory,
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

export function createBuyPolicyInputDiagnostic({ snapshot, input, hasRecoveryInventory } = {}) {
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
    ...createSnapshotLifecycleDiagnostic({ snapshot, hasRecoveryInventory }),
    ...createSnapshotOrderDiagnostic({ snapshot }),
  }
}

export function getSellDecisionBranch({ sellDecision } = {}) {
  const decision = sellDecision?.decision ?? {}
  if (decision.outcome === "SUBMIT") {
    return "ELIGIBLE_SELL"
  }
  if (decision.outcome === "RECONCILE") {
    return "ORDER_RECONCILIATION"
  }
  if (decision.outcome === "WAIT") {
    return "SELL_WAIT"
  }
  if (decision.outcome === "BLOCK") {
    return "FAIL_CLOSED_STOP"
  }
  return "SELL_NO_ACTION"
}

export function getBuyDecisionReasonBranch({ reasonCode } = {}) {
  switch (reasonCode) {
    case "RECONCILIATION_INCOMPLETE":
      return "RECONCILIATION_GATE"
    case "STRATEGY_STOPPED":
    case "MARKET_PAUSED":
      return "READINESS_GATE"
    case "BUY_EXCHANGE_FILTER_REJECTED":
      return "EXCHANGE_FILTER"
    case "INVESTMENT_LIMIT_REACHED":
      return "INVESTMENT_LIMIT"
    case "WAIT_FOR_EXISTING_RS_BUY":
    case "WAIT_FOR_EXISTING_RS_SELL":
      return "EXISTING_ORDER_LIFECYCLE"
    case "CYCLE_CLOSED":
    case "CYCLE_UNRESOLVED":
      return "CYCLE_LIFECYCLE_BLOCK"
    default:
      return undefined
  }
}

export function getBuyDecisionOutcomeBranch({ outcome } = {}) {
  switch (outcome) {
    case "SUBMIT":
      return "ELIGIBLE_BUY"
    case "RECONCILE":
      return "ORDER_RECONCILIATION"
    case "BLOCK":
      return "FAIL_CLOSED_STOP"
    case "WAIT":
      return "POLICY_WAIT"
    default:
      return "POLICY_NO_ACTION"
  }
}

export function getBuyDecisionBranch({ buyDecision } = {}) {
  const { decision = {}, failure } = buyDecision ?? {}
  if (failure) {
    return "POLICY_FAILURE"
  }
  return getBuyDecisionReasonBranch({
    reasonCode: decision.reasonCode,
  }) ?? getBuyDecisionOutcomeBranch({
    outcome: decision.outcome,
  })
}

export function createDiagnosticErrorCodes({ errors } = {}) {
  return Array.isArray(errors)
    ? errors.map((error) => error?.code ?? error?.name ?? "UNKNOWN")
    : []
}

export function createAuthorizationDiagnostic({ authorization } = {}) {
  return {
    ok: authorization?.ok === true,
    allowed: authorization?.data?.allowed === true,
    reasonCode: authorization?.data?.reasonCode ?? authorization?.reasonCode,
    errorCodes: createDiagnosticErrorCodes({ errors: authorization?.errors }),
  }
}

export function createSubmittedOrderDiagnostic({ order } = {}) {
  if (!order) {
    return null
  }
  return {
    clientOrderId: order.clientOrderId,
    brokerOrderId: order.brokerOrderId,
    symbol: order.market?.symbol,
    marketId: order.market?.id,
    side: order.side,
    status: order.status,
    type: order.type,
    purpose: order.ownership?.purpose,
    strategyId: order.ownership?.strategyId,
    positionId: order.ownership?.positionId,
    cycleId: order.ownership?.cycleId,
    price: order.limitPrice?.amount ?? order.price,
    quantity: order.originalQuantity?.amount ?? order.quantity,
    executedQuantity: order.executedQuantity?.amount ?? order.executedQuantity,
  }
}

export function createSubmissionDiagnostic({ submission } = {}) {
  const data = submission?.data ?? {}
  const submittedOrders = Array.isArray(data.submittedOrders) ? data.submittedOrders : []
  return {
    ok: submission?.ok === true,
    submitted: data.submitted === true,
    deferred: data.deferred === true,
    reason: data.reason ?? data.reasonCode ?? null,
    submittedOrderCount: submittedOrders.length,
    order: createSubmittedOrderDiagnostic({ order: data.order }),
    errorCodes: createDiagnosticErrorCodes({ errors: submission?.errors }),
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

export function getAuthorizationFailure({ authorization }) {
  if (authorization?.ok === true && authorization.data?.allowed === true) {
    return null
  }
  if (authorization?.ok === true || authorization?.ok === false) {
    return authorization
  }
  return toResult({
    error: new TypeError("Legacy Position Reducer action authorization returned an invalid result"),
  })
}

export function getAuthorizationReasonCode({ authorization } = {}) {
  return authorization?.data?.reason ??
    authorization?.data?.reasonCode ??
    authorization?.reasonCode ??
    authorization?.errors?.[0]?.code ??
    null
}

export function createSubmissionTraceDiagnostic({ submission } = {}) {
  const data = submission?.data ?? {}
  const error = submission?.errors?.[0]
  return {
    submissionSummary: createSubmissionDiagnostic({ submission }),
    errorCodes: createDiagnosticErrorCodes({
      errors: submission?.errors,
    }),
    order: createSubmittedOrderDiagnostic({
      order: data.order ?? data.submittedOrders?.[0],
    }),
    failure: createPolicyFailureDiagnostic({
      failure: error,
    }),
    reason: data.reason ?? data.reasonCode ?? error?.code ?? null,
  }
}

function createSellPairConfigDiagnostic({ pairConfig } = {}) {
  return {
    minProfit: pairConfig?.minProfit,
    sellQuantity: pairConfig?.sellQuantity,
    makerPercent: pairConfig?.makerPercent,
    takerPercent: pairConfig?.takerPercent,
    keepQuantity: pairConfig?.keepQuantity,
    externalOrdersPolicy: pairConfig?.externalOrdersPolicy,
    enableVolatilityProtection: pairConfig?.enableVolatilityProtection,
  }
}

function createSellLegacyPositionDiagnostic({ pairConfig } = {}) {
  const legacyPosition = pairConfig?.legacyPosition ?? {}
  return {
    invested: legacyPosition.invested,
    quantity: legacyPosition.quantity,
  }
}

export function createSellPolicyInputDiagnostic({ input, snapshot } = {}) {
  return {
    marketPrice: createMarketPriceInputDiagnostic({
      marketPrice: input?.marketPrice,
    }),
    pairConfig: createSellPairConfigDiagnostic({
      pairConfig: input?.pairConfig,
    }),
    legacyPosition: createSellLegacyPositionDiagnostic({
      pairConfig: input?.pairConfig,
    }),
    ...createMarketMetadataInputDiagnostic({
      marketMetadata: input?.marketMetadata,
    }),
    ...createSnapshotAccountingDiagnostic({ snapshot }),
    ...createSnapshotLifecycleDiagnostic({ snapshot, hasRecoveryInventory }),
    ...createSnapshotOrderDiagnostic({ snapshot }),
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

export function createRawTransitionSnapshotDiagnostic({ input, snapshot, hasRecoveryInventory } = {}) {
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
    ...createSnapshotLifecycleDiagnostic({ snapshot, hasRecoveryInventory }),
    ...createSnapshotOrderDiagnostic({ snapshot }),
  }
}

export function createValidatedTransitionSnapshotDiagnostic({ snapshot, sellEligibility, hasRecoveryInventory } = {}) {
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
    readiness: {
      strategyStopped: snapshot.strategyStopped,
      buyAdmissionBlocked: snapshot.buyAdmissionBlocked === true,
      sellAdmissionBlocked: snapshot.sellAdmissionBlocked,
      marketPaused: snapshot.marketPaused,
      reconciliationComplete: snapshot.reconciliationComplete,
    },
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

export function createSnapshotReadinessDiagnostic({ snapshot } = {}) {
  return {
    strategyStopped: snapshot?.strategyStopped,
    buyAdmissionBlocked: snapshot?.buyAdmissionBlocked === true,
    sellAdmissionBlocked: snapshot?.sellAdmissionBlocked,
    marketPaused: snapshot?.marketPaused,
    reconciliationComplete: snapshot?.reconciliationComplete,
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
    legacyPosition: createSellLegacyPositionDiagnostic({
      pairConfig: input?.pairConfig,
    }),
    ...createMarketMetadataInputDiagnostic({
      marketMetadata: input?.marketMetadata,
    }),
  }
}

