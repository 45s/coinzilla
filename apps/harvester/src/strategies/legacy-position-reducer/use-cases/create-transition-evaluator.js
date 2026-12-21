import {
  assertDecimalString,
  compareDecimal,
  roundDecimalToIncrement,
  toResult,
} from "@coinzilla/utils"
import { emitSafeOrderDiagnostic } from "../../../application/logging/emit-safe-order-diagnostic.js"
import { StrategyId } from "../../../shared/domain/strategy-ids.js"
import { evaluateLegacyPositionReducerBuyDecision } from "../domain/evaluate-buy-decision.js"
import { evaluateLegacyPositionReducerSellDecision } from "../domain/evaluate-sell-decision.js"
import { LegacyPositionReducerSellPolicyEvaluationError } from "../domain/transition-error.js"

function validateTransitionInput({ symbol, marketPrice, marketMetadata, pairConfig }) {
  if (typeof symbol !== "string" || !symbol.trim()) {
    throw new TypeError("Legacy Position Reducer transition requires a market symbol")
  }
  if (!marketPrice || marketPrice.symbol !== symbol) {
    throw new TypeError("Legacy Position Reducer transition requires a matching market-price snapshot")
  }
  assertDecimalString({
    value: marketPrice.price,
    field: "marketPrice.price",
  })
  if (compareDecimal({
    left: marketPrice.price,
    right: "0",
  }) <= 0) {
    throw new RangeError("marketPrice.price must be greater than zero")
  }
  if (!marketMetadata?.market || marketMetadata.market.symbol !== symbol) {
    throw new TypeError("Legacy Position Reducer transition requires matching canonical market metadata")
  }
  if (!pairConfig || typeof pairConfig !== "object" || Array.isArray(pairConfig)) {
    throw new TypeError("Legacy Position Reducer transition requires pairConfig")
  }
}

function validateSnapshot(snapshot) {
  if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) {
    throw new TypeError("Legacy Position Reducer transition snapshot must be an object")
  }
  if (!Array.isArray(snapshot.activeOrders)) {
    throw new TypeError("Legacy Position Reducer transition snapshot activeOrders must be an array")
  }
  if (typeof snapshot.strategyStopped !== "boolean" ||
      typeof snapshot.marketPaused !== "boolean" ||
      typeof snapshot.reconciliationComplete !== "boolean" ||
      typeof snapshot.sellAdmissionBlocked !== "boolean") {
    throw new TypeError("Legacy Position Reducer transition snapshot requires explicit readiness flags")
  }
  return snapshot
}

function hasRecoveryInventory({ recoveryPosition }) {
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

function canEvaluateSell({ snapshot }) {
  const partiallyFilledRecoveryBuyOrders = snapshot.activeOrders.filter((order) =>
    order.side === "BUY" &&
    order.ownership?.strategyId === StrategyId.LEGACY_POSITION_REDUCER &&
    order.status === "PARTIALLY_FILLED")
  const hasBlockingActiveOrders = snapshot.activeOrders.some((order) =>
    order.side !== "BUY" ||
    order.ownership?.strategyId !== StrategyId.LEGACY_POSITION_REDUCER ||
    order.status !== "PARTIALLY_FILLED")
  return hasBlockingActiveOrders === false &&
    partiallyFilledRecoveryBuyOrders.length <= 1 &&
    snapshot.cycleState?.status === "ACCUMULATING" &&
    snapshot.strategyStopped === false &&
    snapshot.sellAdmissionBlocked === false &&
    snapshot.marketPaused === false &&
    snapshot.reconciliationComplete === true &&
    hasRecoveryInventory({
      recoveryPosition: snapshot.recoveryPosition,
    })
}

function getPriceTickSize({ marketMetadata }) {
  const { constraints: rules } = marketMetadata.tradingRules ?? {}
  if (!Array.isArray(rules)) {
    throw new TypeError("Legacy Position Reducer SELL submission requires normalized exchange trading rules")
  }
  const matches = rules.filter((rule) => rule.type === "PRICE_INCREMENT")
  if (matches.length !== 1 || matches[0].status !== "SUPPORTED") {
    throw new Error("Legacy Position Reducer SELL submission requires one supported PRICE_INCREMENT rule")
  }
  const amount = matches[0].value?.amount
  assertDecimalString({
    value: amount,
    field: "PRICE_INCREMENT",
  })
  if (compareDecimal({
    left: amount,
    right: "0",
  }) <= 0) {
    throw new RangeError("PRICE_INCREMENT must be greater than zero")
  }
  return amount
}

function createSellAction({ sellDecision, snapshot, marketPrice, marketMetadata, minProfit }) {
  if (sellDecision.decision?.outcome !== "SUBMIT") {
    return undefined
  }
  const { orderIntent } = sellDecision
  if (!orderIntent?.plan || orderIntent.side !== "SELL") {
    throw new TypeError("Legacy Position Reducer SELL policy returned an incomplete order intent")
  }
  assertDecimalString({
    value: minProfit,
    field: "pairConfig.minProfit",
  })
  assertDecimalString({
    value: orderIntent.plan.price,
    field: "sellPlan.price",
  })
  // The profitable plan price is a minimum SELL limit, not a market-price
  // trigger. A below-target market must still receive a resting SELL at that
  // minimum; a higher market may improve the submitted limit without weakening
  // any of the planner's independent profitability gates.
  const sellLimitPrice = compareDecimal({
    left: marketPrice.price,
    right: orderIntent.plan.price,
  }) > 0
    ? marketPrice.price
    : orderIntent.plan.price
  const price = roundDecimalToIncrement({
    value: sellLimitPrice,
    increment: getPriceTickSize({
      marketMetadata,
    }),
    direction: "up",
  })
  if (compareDecimal({
    left: price,
    right: orderIntent.plan.price,
  }) < 0) {
    throw new Error("Legacy Position Reducer SELL execution price fell below its planned profitability target")
  }
  return Object.freeze({
    ...orderIntent,
    plan: Object.freeze({
      ...orderIntent.plan,
      minProfit,
    }),
    side: "SELL",
    purpose: "RECOVERY_SELL",
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    positionId: snapshot.cycleState.positionId,
    cycleId: snapshot.cycleState.cycleId,
    price,
  })
}

function createBuyAction({ buyDecision }) {
  if (buyDecision.decision?.outcome !== "SUBMIT") {
    return undefined
  }
  if (!buyDecision.action || buyDecision.action.side !== "BUY") {
    throw new TypeError("Legacy Position Reducer BUY policy returned an incomplete order action")
  }
  return Object.freeze({
    ...buyDecision.action,
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
  })
}

function evaluateBuy({ evaluateBuyDecision, snapshot, input }) {
  return evaluateBuyDecision({
    ...snapshot,
    strategyStopped: snapshot.strategyStopped === true || snapshot.buyAdmissionBlocked === true,
    marketPrice: input.marketPrice,
    marketMetadata: input.marketMetadata,
    pairConfig: input.pairConfig,
  })
}

function evaluateSell({ evaluateSellDecision, snapshot, input }) {
  return evaluateSellDecision({
    pairConfig: input.pairConfig,
    marketMetadata: input.marketMetadata,
    cycleState: snapshot.cycleState,
    stopState: snapshot.stopState,
    planInput: snapshot.planInput,
  })
}

/**
 * Compose the pure Legacy Position Reducer BUY/SELL policies with the durable order
 * submitter. The SELL policy's planned minimum price is a LIMIT floor,
 * not a market-price trigger: below it, the evaluator submits one owned mixed
 * SELL at the profitable floor so it can rest; above it, the evaluator may
 * follow the higher market price. Existing orders, STOP, pause and incomplete
 * reconciliation always take precedence over new actions.
 *
 * The snapshot provider owns recovery-cycle identity, actual BUY VWAP,
 * Position/legacy accounting, available Spot allocation and pending BUY
 * commitment. This evaluator does not invent or persist those facts.
 *
 * @param {object} input Dependencies for reading the current LPR snapshot and submitting one owned action.
 * @param {Function} input.getSnapshot Read the authoritative market/cycle/account snapshot.
 * @param {Function} input.submitOrder Submit through createLegacyPositionReducerOrderSubmitter.
 * @param {Function} [input.authorizeAction] Authorize account-wide quote/base commitments before submission.
 * @param {Function} [input.evaluateBuyDecision] Pure LPR BUY policy override for testing.
 * @param {Function} [input.evaluateSellDecision] Pure LPR SELL policy override for testing.
 * @returns {Function} Async transition evaluator for createLatestTransitionEvaluator.
 */
function createOrderActionDiagnostic({ action } = {}) {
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

function createOrderIntentDiagnostic({ orderIntent } = {}) {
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

function createPolicyDecisionDiagnostic({ decision } = {}) {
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

function createPolicyFailureDiagnostic({ failure } = {}) {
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

function createActiveOrderDiagnostics({ activeOrders } = {}) {
  if (!Array.isArray(activeOrders)) {
    return undefined
  }
  return activeOrders.map((order) => ({
    invalidEntry: !order || typeof order !== "object" || Array.isArray(order),
    entryType: Array.isArray(order) ? "array" : typeof order,
    clientOrderId: order?.clientOrderId,
    brokerOrderId: order?.brokerOrderId,
    symbol: order?.market?.symbol,
    marketId: order?.market?.id,
    side: order?.side,
    status: order?.status,
    type: order?.type,
    strategyId: order?.ownership?.strategyId,
    positionId: order?.ownership?.positionId,
    cycleId: order?.ownership?.cycleId,
    purpose: order?.ownership?.purpose,
    price: order?.limitPrice?.amount ?? order?.price,
    quantity: order?.originalQuantity?.amount ?? order?.quantity,
    executedQuantity: order?.executedQuantity?.amount ?? order?.executedQuantity,
  }))
}

function createTradingRuleDiagnostics({ marketMetadata } = {}) {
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

function createBuyPolicyInputDiagnostic({ snapshot, input } = {}) {
  return {
    marketPrice: {
      symbol: input.marketPrice?.symbol,
      price: input.marketPrice?.price,
      timestamp: input.marketPrice?.timestamp,
      sequence: input.marketPrice?.sequence,
      source: input.marketPrice?.source,
      eventId: input.marketPrice?.eventId,
    },
    pairConfig: {
      orderQuantity: input.pairConfig?.orderQuantity,
      sellQuantity: input.pairConfig?.sellQuantity,
      priceStepPercent: input.pairConfig?.priceStepPercent,
      investment: input.pairConfig?.investment,
      minProfit: input.pairConfig?.minProfit,
      makerPercent: input.pairConfig?.makerPercent,
      takerPercent: input.pairConfig?.takerPercent,
      keepQuantity: input.pairConfig?.keepQuantity,
      externalOrdersPolicy: input.pairConfig?.externalOrdersPolicy,
      enableVolatilityProtection: input.pairConfig?.enableVolatilityProtection,
    },
    legacyPosition: {
      invested: input.pairConfig?.legacyPosition?.invested,
      quantity: input.pairConfig?.legacyPosition?.quantity,
    },
    supportedOrderTypes: input.marketMetadata?.supportedOrderTypes,
    marketMetadata: {
      symbol: input.marketMetadata?.market?.symbol,
      marketId: input.marketMetadata?.market?.id,
      baseAssetId: input.marketMetadata?.market?.baseAsset?.id,
      quoteAssetId: input.marketMetadata?.market?.quoteAsset?.id,
      orderType: input.marketMetadata?.orderType,
    },
    tradingRules: createTradingRuleDiagnostics({
      marketMetadata: input.marketMetadata,
    }),
    tradingRulesValid: Array.isArray(input.marketMetadata?.tradingRules?.constraints),
    tradingRuleCount: Array.isArray(input.marketMetadata?.tradingRules?.constraints)
      ? input.marketMetadata.tradingRules.constraints.length
      : 0,
    cycleState: createCycleStateDiagnostic({
      cycleState: snapshot.cycleState,
    }),
    previousDecision: createPolicyDecisionDiagnostic({
      decision: snapshot.previousDecision,
    }),
    recoveryPosition: createRecoveryPositionDiagnostic({
      recoveryPosition: snapshot.recoveryPosition,
    }),
    cumulativeNetSellProceeds: snapshot.cumulativeNetSellProceeds ?? "0",
    pendingBuyCommitment: snapshot.pendingBuyCommitment ?? "0",
    activeOrders: createActiveOrderDiagnostics({
      activeOrders: snapshot.activeOrders,
    }),
    activeOrdersValid: Array.isArray(snapshot.activeOrders),
    activeOrderCount: Array.isArray(snapshot.activeOrders)
      ? snapshot.activeOrders.length
      : null,
    stopState: {
      status: snapshot.stopState?.status ?? null,
      reasonCode: snapshot.stopState?.decision?.reasonCode ?? null,
    },
    readiness: {
      strategyStopped: snapshot.strategyStopped === true || snapshot.buyAdmissionBlocked === true,
      buyAdmissionBlocked: snapshot.buyAdmissionBlocked === true,
      marketPaused: snapshot.marketPaused,
      reconciliationComplete: snapshot.reconciliationComplete,
    },
    lastBuyPrice: snapshot.lastBuyPrice ?? null,
  }
}

function getSellDecisionBranch({ sellDecision } = {}) {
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

function getBuyDecisionReasonBranch({ reasonCode } = {}) {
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

function getBuyDecisionOutcomeBranch({ outcome } = {}) {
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

function getBuyDecisionBranch({ buyDecision } = {}) {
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
function createDiagnosticErrorCodes({ errors } = {}) {
  return Array.isArray(errors)
    ? errors.map((error) => error?.code ?? error?.name ?? "UNKNOWN")
    : []
}

function createAuthorizationDiagnostic({ authorization } = {}) {
  return {
    ok: authorization?.ok === true,
    allowed: authorization?.data?.allowed === true,
    reasonCode: authorization?.data?.reasonCode ?? authorization?.reasonCode,
    errorCodes: createDiagnosticErrorCodes({ errors: authorization?.errors }),
  }
}

function createSubmittedOrderDiagnostic({ order } = {}) {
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

function createSubmissionDiagnostic({ submission } = {}) {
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

function createCycleStateDiagnostic({ cycleState } = {}) {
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

function createRecoveryPositionDiagnostic({ recoveryPosition } = {}) {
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

function createPlanInputDiagnostic({ planInput } = {}) {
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

function getAuthorizationFailure({ authorization }) {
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

function getAuthorizationReasonCode({ authorization } = {}) {
  return authorization?.data?.reason ??
    authorization?.data?.reasonCode ??
    authorization?.reasonCode ??
    authorization?.errors?.[0]?.code ??
    null
}

function traceAuthorizationInput({
    logger,
    input,
    action,
    lifecycleDecision,
  }) {
  logger?.debug?.({
    message: "LPR_ORDER_TRACE authorization.input",
    symbol: input.symbol,
    action: createOrderActionDiagnostic({ action }),
    lifecycleDecision: createPolicyDecisionDiagnostic({ decision: { decision: lifecycleDecision } }),
  })
}

function traceAuthorizationOutput({
    logger,
    input,
    authorization,
  }) {
  logger?.debug?.({
    message: "LPR_ORDER_TRACE authorization.output",
    symbol: input.symbol,
    authorizationSummary: createAuthorizationDiagnostic({ authorization }),
    errorCodes: createDiagnosticErrorCodes({
      errors: authorization?.errors,
    }),
    reasonCode: getAuthorizationReasonCode({ authorization }),
    failure: createPolicyFailureDiagnostic({
      failure: authorization?.errors?.[0],
    }),
  })
}

function traceSubmissionInvoke({
    logger,
    input,
    action,
  }) {
  logger?.debug?.({
    message: "LPR_ORDER_TRACE submission.invoke",
    symbol: input.symbol,
    action: createOrderActionDiagnostic({ action }),
  })
}

function createSubmissionTraceDiagnostic({ submission } = {}) {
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

function traceSubmissionResult({
  logger,
  input,
  action,
  submission,
}) {
  const diagnostic = createSubmissionTraceDiagnostic({
    submission,
  })
  logger?.debug?.({
    message: "LPR_ORDER_TRACE submission.result",
    symbol: input.symbol,
    marketEventId: input.marketEventId ?? null,
    action: createOrderActionDiagnostic({ action }),
    ...diagnostic,
  })
}

async function submitAuthorizedAction({
  logger,
  authorizeAction,
  submitOrder,
  action,
  lifecycleDecision,
  snapshot,
  input,
} = {}) {
  traceAuthorizationInput({
    logger,
    input,
    action,
    lifecycleDecision,
  })
  const authorization = await authorizeAction({
    action,
    lifecycleDecision,
    snapshot,
    input,
  })
  traceAuthorizationOutput({
    logger,
    input,
    authorization,
  })
  const authorizationFailure = getAuthorizationFailure({ authorization })
  if (authorizationFailure) {
    return authorizationFailure
  }
  traceSubmissionInvoke({
    logger,
    input,
    action,
  })
  const submission = await submitOrder({
    lifecycleDecision,
    action,
    marketMetadata: input.marketMetadata,
  })
  traceSubmissionResult({
    logger,
    input,
    action,
    submission,
  })
  return submission
}

function createSellActionFromDecision({ sellDecision, snapshot, input }) {
  if (sellDecision.decision?.outcome !== "SUBMIT") {
    return null
  }
  return createSellAction({
    sellDecision,
    snapshot,
    marketPrice: input.marketPrice,
    marketMetadata: input.marketMetadata,
    minProfit: String(input.pairConfig.minProfit),
  })
}

function handleBlockedSellDecision({ logger, input, sellDecision }) {
  logger?.debug?.({
    message: "LPR_ORDER_TRACE sell_decision.blocked",
    symbol: input.symbol,
    outcome: sellDecision.decision?.outcome ?? "NO_DECISION",
    reasonCode: sellDecision.decision?.reasonCode ?? "NO_SUBMIT_DECISION",
    explanation: sellDecision.decision?.explanation ?? null,
  })
  return sellDecision.decision?.outcome === "SUBMIT" ? undefined : sellDecision
}

function evaluateSellWithErrorContext({ evaluateSellDecision, snapshot, input }) {
  try {
    return evaluateSell({
      evaluateSellDecision,
      snapshot,
      input,
    })
  } catch (cause) {
    throw new LegacyPositionReducerSellPolicyEvaluationError({
      symbol: input.symbol,
      cause,
    })
  }
}

function traceSellPolicyInput({ logger, input, snapshot }) {
  logger?.debug?.({
    message: "LPR_ORDER_TRACE sell_decision.input",
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    stage: "SELL_POLICY_INPUT",
    symbol: input.symbol,
    marketEventId: input.marketEventId ?? null,
    marketPrice: {
      symbol: input.marketPrice.symbol,
      price: input.marketPrice.price,
      timestamp: input.marketPrice.timestamp,
      sequence: input.marketPrice.sequence,
      source: input.marketPrice.source,
      eventId: input.marketPrice.eventId,
    },
    pairConfig: {
      minProfit: input.pairConfig.minProfit,
      sellQuantity: input.pairConfig.sellQuantity,
      makerPercent: input.pairConfig.makerPercent,
      takerPercent: input.pairConfig.takerPercent,
      keepQuantity: input.pairConfig.keepQuantity,
      externalOrdersPolicy: input.pairConfig.externalOrdersPolicy,
      enableVolatilityProtection: input.pairConfig.enableVolatilityProtection,
    },
    legacyPosition: {
      invested: input.pairConfig.legacyPosition?.invested,
      quantity: input.pairConfig.legacyPosition?.quantity,
    },
    supportedOrderTypes: input.marketMetadata?.supportedOrderTypes,
    marketMetadata: {
      symbol: input.marketMetadata.market.symbol,
      marketId: input.marketMetadata.market.id ?? null,
      baseAssetId: input.marketMetadata.market.baseAsset?.id,
      quoteAssetId: input.marketMetadata.market.quoteAsset?.id,
      orderType: input.marketMetadata.orderType,
    },
    tradingRules: createTradingRuleDiagnostics({
      marketMetadata: input.marketMetadata,
    }),
    cycleState: createCycleStateDiagnostic({
      cycleState: snapshot.cycleState,
    }),
    previousDecision: createPolicyDecisionDiagnostic({
      decision: snapshot.previousDecision,
    }),
    recoveryPosition: createRecoveryPositionDiagnostic({
      recoveryPosition: snapshot.recoveryPosition,
    }),
    stopState: {
      status: snapshot.stopState?.status ?? null,
      reasonCode: snapshot.stopState?.decision?.reasonCode ?? null,
    },
    planInput: createPlanInputDiagnostic({
      planInput: snapshot.planInput,
    }),
    activeOrders: createActiveOrderDiagnostics({
      activeOrders: snapshot.activeOrders,
    }),
    activeOrderCount: snapshot.activeOrders.length,
    readiness: {
      strategyStopped: snapshot.strategyStopped,
      sellAdmissionBlocked: snapshot.sellAdmissionBlocked,
      marketPaused: snapshot.marketPaused,
      reconciliationComplete: snapshot.reconciliationComplete,
    },
  })

}

function traceSellPolicyOutput({ logger, input, sellDecision }) {
  const branch = getSellDecisionBranch({
    sellDecision,
  })
  logger?.debug?.({
    message: "LPR_ORDER_TRACE sell_decision.output",
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    stage: "SELL_POLICY_OUTPUT",
    symbol: input.symbol,
    marketEventId: input.marketEventId ?? null,
    sellDecision: createPolicyDecisionDiagnostic({ decision: sellDecision }),
    stopState: sellDecision.stopState,
    stopDecision: createPolicyDecisionDiagnostic({
      decision: sellDecision.stopDecision,
    }),
    orderIntent: createOrderIntentDiagnostic({
      orderIntent: sellDecision.orderIntent,
    }),
    action: createOrderActionDiagnostic({
      action: sellDecision.action,
    }),
    plan: sellDecision.orderIntent?.plan,
    branch,
  })
  logger?.debug?.({
    message: "LPR_ORDER_TRACE sell_decision.branch",
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    stage: "SELL_POLICY_BRANCH",
    symbol: input.symbol,
    marketEventId: input.marketEventId ?? null,
    branch,
    outcome: sellDecision.decision?.outcome ?? null,
    reasonCode: sellDecision.decision?.reasonCode ?? null,
    explanation: sellDecision.decision?.explanation ?? null,
  })
  return branch
}

function traceBuyPolicyInput({ logger, input, snapshot }) {
  logger?.debug?.({
    message: "LPR_ORDER_TRACE buy_decision.input",
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    stage: "BUY_POLICY_INPUT",
    symbol: input.symbol,
    marketEventId: input.marketEventId ?? null,
    ...createBuyPolicyInputDiagnostic({
      snapshot,
      input,
    }),
  })

}

function traceBuyPolicyOutput({ logger, input, buyDecision }) {
  const branch = getBuyDecisionBranch({
    buyDecision,
  })
  logger?.debug?.({
    message: "LPR_ORDER_TRACE buy_decision.output",
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    stage: "BUY_POLICY_OUTPUT",
    symbol: input.symbol,
    marketEventId: input.marketEventId ?? null,
    buyDecision: createPolicyDecisionDiagnostic({ decision: buyDecision }),
    stopState: buyDecision.stopState,
    stopDecision: createPolicyDecisionDiagnostic({
      decision: buyDecision.stopDecision,
    }),
    orderIntent: createOrderIntentDiagnostic({
      orderIntent: buyDecision.orderIntent,
    }),
    action: createOrderActionDiagnostic({
      action: buyDecision.action,
    }),
    buyDisposition: buyDecision.buyDisposition,
    failure: createPolicyFailureDiagnostic({
      failure: buyDecision.failure,
    }),
    branch,
  })
  logger?.debug?.({
    message: "LPR_ORDER_TRACE buy_decision.branch",
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    stage: "BUY_POLICY_BRANCH",
    symbol: input.symbol,
    marketEventId: input.marketEventId ?? null,
    branch,
    outcome: buyDecision.decision?.outcome ?? null,
    reasonCode: buyDecision.decision?.reasonCode ?? null,
    explanation: buyDecision.decision?.explanation ?? null,
  })
  return branch
}

async function evaluateLegacyPositionReducerSellTransition({
  logger,
  input,
  snapshot,
  submitOrder,
  authorizeAction,
  evaluateSellDecision,
}) {
  traceSellPolicyInput({
    logger,
    input,
    snapshot,
  })
  const sellDecision = evaluateSellWithErrorContext({
    evaluateSellDecision,
    snapshot,
    input,
  })
  traceSellPolicyOutput({
    logger,
    input,
    sellDecision,
  })
  const action = createSellActionFromDecision({
    sellDecision,
    snapshot,
    input,
  })
  if (!action) {
    return handleBlockedSellDecision({
      logger,
      input,
      sellDecision,
    })
  }
  logger?.debug?.({
    message: "LPR_ORDER_TRACE sell_action.created",
    symbol: input.symbol,
    action: createOrderActionDiagnostic({ action }),
  })
  return submitAuthorizedAction({
    logger,
    authorizeAction,
    submitOrder,
    action,
    lifecycleDecision: sellDecision.decision,
    snapshot,
    input,
  })
}

async function evaluateLegacyPositionReducerBuyTransition({
  logger,
  input,
  snapshot,
  submitOrder,
  authorizeAction,
  evaluateBuyDecision,
}) {
  traceBuyPolicyInput({
    logger,
    input,
    snapshot,
  })
  const buyDecision = evaluateBuy({
    evaluateBuyDecision,
    snapshot,
    input,
  })
  const branch = traceBuyPolicyOutput({
    logger,
    input,
    buyDecision,
  })
  const action = createBuyAction({
    buyDecision,
  })
  if (!action) {
    logger?.debug?.({
      message: "LPR_ORDER_TRACE buy_decision.blocked",
      symbol: input.symbol,
      outcome: buyDecision.decision?.outcome ?? "NO_DECISION",
      reasonCode: buyDecision.decision?.reasonCode ?? "NO_BUY_ACTION",
      explanation: buyDecision.decision?.explanation ?? null,
      branch,
    })
    return buyDecision
  }
  logger?.debug?.({
    message: "LPR_ORDER_TRACE buy_action.created",
    symbol: input.symbol,
    action: createOrderActionDiagnostic({ action }),
  })
  return submitAuthorizedAction({
    logger,
    authorizeAction,
    submitOrder,
    action,
    lifecycleDecision: buyDecision.decision,
    snapshot,
    input,
  })
}
function createTransitionSnapshotDiagnostic({ snapshot }) {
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
    recoveryInventoryPresent = hasRecoveryInventory({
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

async function getAndTraceTransitionSnapshot({ logger, input, getSnapshot }) {
  logger?.debug?.({
    message: "LPR_ORDER_TRACE snapshot.request",
    symbol: input.symbol,
  })
  const rawSnapshot = await getSnapshot(input)
  logger?.debug?.({
    message: "LPR_ORDER_TRACE snapshot.input",
    symbol: input.symbol,
    marketEventId: input.marketEventId ?? null,
    marketPrice: {
      symbol: input.marketPrice?.symbol,
      price: input.marketPrice?.price,
      timestamp: input.marketPrice?.timestamp,
      sequence: input.marketPrice?.sequence,
      source: input.marketPrice?.source,
      eventId: input.marketPrice?.eventId,
    },
    pairConfig: {
      orderQuantity: input.pairConfig?.orderQuantity,
      sellQuantity: input.pairConfig?.sellQuantity,
      priceStepPercent: input.pairConfig?.priceStepPercent,
      investment: input.pairConfig?.investment,
      minProfit: input.pairConfig?.minProfit,
      makerPercent: input.pairConfig?.makerPercent,
      takerPercent: input.pairConfig?.takerPercent,
      keepQuantity: input.pairConfig?.keepQuantity,
      externalOrdersPolicy: input.pairConfig?.externalOrdersPolicy,
      enableVolatilityProtection: input.pairConfig?.enableVolatilityProtection,
    },
    legacyPosition: {
      invested: input.pairConfig?.legacyPosition?.invested,
      quantity: input.pairConfig?.legacyPosition?.quantity,
    },
    supportedOrderTypes: input.marketMetadata?.supportedOrderTypes,
    marketMetadata: {
      symbol: input.marketMetadata?.market?.symbol,
      marketId: input.marketMetadata?.market?.id,
      baseAssetId: input.marketMetadata?.market?.baseAsset?.id,
      quoteAssetId: input.marketMetadata?.market?.quoteAsset?.id,
      orderType: input.marketMetadata?.orderType,
    },
    tradingRules: createTradingRuleDiagnostics({
      marketMetadata: input.marketMetadata,
    }),
    tradingRulesValid: Array.isArray(input.marketMetadata?.tradingRules?.constraints),
    tradingRuleCount: Array.isArray(input.marketMetadata?.tradingRules?.constraints)
      ? input.marketMetadata.tradingRules.constraints.length
      : 0,
    cycleState: createCycleStateDiagnostic({
      cycleState: rawSnapshot?.cycleState,
    }),
    previousDecision: createPolicyDecisionDiagnostic({
      decision: rawSnapshot?.previousDecision,
    }),
    recoveryPosition: createRecoveryPositionDiagnostic({
      recoveryPosition: rawSnapshot?.recoveryPosition,
    }),
    planInput: createPlanInputDiagnostic({
      planInput: rawSnapshot?.planInput,
    }),
    cumulativeNetSellProceeds: rawSnapshot?.cumulativeNetSellProceeds ?? null,
    pendingBuyCommitment: rawSnapshot?.pendingBuyCommitment ?? null,
    lastBuyPrice: rawSnapshot?.lastBuyPrice ?? null,
    activeOrders: createActiveOrderDiagnostics({
      activeOrders: rawSnapshot?.activeOrders,
    }),
    activeOrdersValid: Array.isArray(rawSnapshot?.activeOrders),
    activeOrderCount: Array.isArray(rawSnapshot?.activeOrders)
      ? rawSnapshot.activeOrders.length
      : null,
    stopState: {
      status: rawSnapshot?.stopState?.status ?? null,
      reasonCode: rawSnapshot?.stopState?.decision?.reasonCode ?? null,
    },
    readiness: {
      strategyStopped: rawSnapshot?.strategyStopped,
      buyAdmissionBlocked: rawSnapshot?.buyAdmissionBlocked === true,
      sellAdmissionBlocked: rawSnapshot?.sellAdmissionBlocked,
      marketPaused: rawSnapshot?.marketPaused,
      reconciliationComplete: rawSnapshot?.reconciliationComplete,
    },
    gates: createTransitionSnapshotDiagnostic({
      snapshot: rawSnapshot ?? {},
    }),
  })
  const snapshot = validateSnapshot(rawSnapshot)
  const sellEligibility = canEvaluateSell({ snapshot })
  logger?.debug?.({
    message: "LPR_ORDER_TRACE snapshot.output",
    symbol: input.symbol,
    activeOrderCount: snapshot.activeOrders.length,
    cycleState: createCycleStateDiagnostic({ cycleState: snapshot.cycleState }),
    recoveryPosition: createRecoveryPositionDiagnostic({ recoveryPosition: snapshot.recoveryPosition }),
    planInput: createPlanInputDiagnostic({ planInput: snapshot.planInput }),
    pendingBuyCommitment: snapshot.pendingBuyCommitment ?? null,
    activeOrders: createActiveOrderDiagnostics({
      activeOrders: snapshot.activeOrders,
    }),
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
  })
  return {
    snapshot,
    sellEligibility,
  }
}

async function evaluateTransitionSnapshot(options) {
  const { logger, input, snapshot, sellEligibility } = options
  if (sellEligibility) {
    const sellResult = await evaluateLegacyPositionReducerSellTransition({
      logger,
      input,
      snapshot,
      submitOrder: options.submitOrder,
      authorizeAction: options.authorizeAction,
      evaluateSellDecision: options.evaluateSellDecision,
    })
    if (sellResult !== undefined) {
      return sellResult
    }
  }
  logger?.debug?.({
    message: "LPR_ORDER_TRACE sell_path.skipped",
    symbol: input.symbol,
    reason: "SELL_ELIGIBILITY_GATES_NOT_MET",
  })
  return evaluateLegacyPositionReducerBuyTransition({
    logger,
    input,
    snapshot,
    submitOrder: options.submitOrder,
    authorizeAction: options.authorizeAction,
    evaluateBuyDecision: options.evaluateBuyDecision,
  })
}

function traceTransitionInput({ logger, input }) {
  logger?.debug?.({
    message: "LPR_ORDER_TRACE transition.input",
    symbol: input?.symbol,
    strategyId: input?.strategyId,
    stage: input?.stage,
    marketEventId: input?.marketEventId ?? null,
    marketPrice: {
      symbol: input?.marketPrice?.symbol,
      price: input?.marketPrice?.price,
      timestamp: input?.marketPrice?.timestamp,
      sequence: input?.marketPrice?.sequence,
      source: input?.marketPrice?.source,
      eventId: input?.marketPrice?.eventId,
    },
    pairConfig: {
      orderQuantity: input?.pairConfig?.orderQuantity,
      sellQuantity: input?.pairConfig?.sellQuantity,
      priceStepPercent: input?.pairConfig?.priceStepPercent,
      investment: input?.pairConfig?.investment,
      minProfit: input?.pairConfig?.minProfit,
      makerPercent: input?.pairConfig?.makerPercent,
      takerPercent: input?.pairConfig?.takerPercent,
      keepQuantity: input?.pairConfig?.keepQuantity,
      externalOrdersPolicy: input?.pairConfig?.externalOrdersPolicy,
      enableVolatilityProtection: input?.pairConfig?.enableVolatilityProtection,
    },
    legacyPosition: {
      invested: input?.pairConfig?.legacyPosition?.invested,
      quantity: input?.pairConfig?.legacyPosition?.quantity,
    },
    marketMetadata: {
      symbol: input?.marketMetadata?.market?.symbol,
      marketId: input?.marketMetadata?.market?.id,
      baseAssetId: input?.marketMetadata?.market?.baseAsset?.id,
      quoteAssetId: input?.marketMetadata?.market?.quoteAsset?.id,
      orderType: input?.marketMetadata?.orderType,
    },
    supportedOrderTypes: input?.marketMetadata?.supportedOrderTypes,
    tradingRules: createTradingRuleDiagnostics({
      marketMetadata: input?.marketMetadata,
    }),
    tradingRulesValid: Array.isArray(input?.marketMetadata?.tradingRules?.constraints),
    tradingRuleCount: Array.isArray(input?.marketMetadata?.tradingRules?.constraints)
      ? input.marketMetadata.tradingRules.constraints.length
      : 0,
  })
}

function traceTransitionStart({ logger, input }) {
  logger?.debug?.({
    message: "LPR_ORDER_TRACE transition.start",
    symbol: input?.symbol,
    marketPrice: {
      symbol: input?.marketPrice?.symbol ?? null,
      price: input?.marketPrice?.price ?? null,
    },
    pairConfig: {
      minProfit: input?.pairConfig?.minProfit ?? null,
    },
  })
}

function traceTransitionError({ logger, input, error }) {
  logger?.debug?.({
    message: "LPR_ORDER_TRACE transition.error",
    symbol: input?.symbol,
    error: {
      name: error?.name,
      message: error?.message,
      code: error?.code,
    },
    failure: createPolicyFailureDiagnostic({
      failure: error,
    }),
  })
}

async function evaluateLegacyPositionReducerTransition(options) {
  const { logger, input } = options
  try {
    traceTransitionInput({
      logger,
      input,
    })
    traceTransitionStart({
      logger,
      input,
    })
    validateTransitionInput(input)
    const transitionSnapshot = await getAndTraceTransitionSnapshot({
      logger,
      input,
      getSnapshot: options.getSnapshot,
    })
    return await evaluateTransitionSnapshot({
      ...options,
      ...transitionSnapshot,
    })
  } catch (error) {
    traceTransitionError({
      logger,
      input,
      error,
    })
    return toResult({ error })
  }
}

/**
 * Compose the pure Legacy Position Reducer BUY/SELL policies with the durable order
 * submitter. The SELL policy's planned minimum price is a LIMIT floor: the evaluator
 * submits one owned mixed SELL at that floor even when the current market is
 * below it, and may use a higher market price without weakening profitability.
 * Existing orders, STOP, pause and incomplete reconciliation always take
 * precedence over new actions.
 *
 * The snapshot provider owns recovery-cycle identity, actual BUY VWAP,
 * Position/legacy accounting, available Spot allocation and pending BUY
 * commitment. This evaluator does not invent or persist those facts.
 *
 * @param {object} input Dependencies for reading the current LPR snapshot and submitting one owned action.
 * @param {Function} input.getSnapshot Read the authoritative market/cycle/account snapshot.
 * @param {Function} input.submitOrder Submit through createLegacyPositionReducerOrderSubmitter.
 * @param {Function} [input.evaluateBuyDecision] Pure LPR BUY policy override for testing.
 * @param {Function} [input.evaluateSellDecision] Pure LPR SELL policy override for testing.
 * @returns {Function} Async transition evaluator for createLatestTransitionEvaluator.
 */
export function createLegacyPositionReducerTransitionEvaluator({
  getSnapshot,
  logger,
  submitOrder,
  authorizeAction = async () => toResult({ data: { allowed: true } }),
  evaluateBuyDecision = evaluateLegacyPositionReducerBuyDecision,
  evaluateSellDecision = evaluateLegacyPositionReducerSellDecision,
} = {}) {
  for (const [name, callback] of Object.entries({
    getSnapshot,
    submitOrder,
    authorizeAction,
    evaluateBuyDecision,
    evaluateSellDecision,
  })) {
    if (typeof callback !== "function") {
      throw new TypeError(`${name} must be a function`)
    }
  }
  return (input = {}) => evaluateLegacyPositionReducerTransition({
    logger: logger
      ? {
          debug: (record) => emitSafeOrderDiagnostic({
            logger,
            record: {
              strategyId: StrategyId.LEGACY_POSITION_REDUCER,
              symbol: input.symbol,
              marketEventId: input.marketEventId ?? null,
              ...record,
            },
            level: "debug",
          }),
        }
      : undefined,
    input,
    getSnapshot,
    submitOrder,
    authorizeAction,
    evaluateBuyDecision,
    evaluateSellDecision,
  })
}
