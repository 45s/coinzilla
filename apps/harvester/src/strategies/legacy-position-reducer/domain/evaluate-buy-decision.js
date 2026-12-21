import {
  addDecimal,
  assertDecimalString,
  compareDecimal,
  maxDecimal,
  multiplyDecimal,
  roundDecimalToIncrement,
  subtractDecimal,
} from "@coinzilla/utils"
import { calculateInitialBuyPrice } from "../../../shared/domain/initial-buy-price.js"
import { StrategyId } from "../../../shared/domain/strategy-ids.js"
import { assertLegacyPositionReducerCycleState } from "./cycle-state.js"
import { LegacyPositionReducerBuyPolicyEvaluationError } from "./transition-error.js"
import {
  applyLegacyPositionReducerLifecycleTransition,
  createLegacyPositionReducerLifecycleDecision,
  createLegacyPositionReducerStopAndReconcileDecision,
} from "./lifecycle-decision.js"
import {
  applyLegacyPositionReducerStopGate,
  createLegacyPositionReducerStopDecision,
  LEGACY_POSITION_REDUCER_LIFECYCLE_OUTCOMES,
} from "./stop-decision.js"

const ACTIVE_ORDER_STATUSES = new Set([
  "PENDING",
  "OPEN",
  "PARTIALLY_FILLED",
  "UNKNOWN",
])

function assertNonNegativeDecimal({ value, field }) {
  assertDecimalString({
    value,
    field,
  })
  if (compareDecimal({
    left: value,
    right: "0",
  }) < 0) {
    throw new RangeError(`${field} must be non-negative`)
  }
}

function assertPositiveDecimal({ value, field }) {
  assertDecimalString({
    value,
    field,
  })
  if (compareDecimal({
    left: value,
    right: "0",
  }) <= 0) {
    throw new RangeError(`${field} must be greater than zero`)
  }
}

class LegacyPositionReducerBuyPolicyTradingRulesUnavailableError extends TypeError {
  constructor({ ruleType } = {}) {
    super(
      `Legacy Position Reducer BUY policy cannot evaluate ${ruleType}: normalized tradingRules.constraints must be an array`,
    )
    this.name = "LegacyPositionReducerBuyPolicyTradingRulesUnavailableError"
    this.code = "HARVESTER_LPR_BUY_POLICY_TRADING_RULES_UNAVAILABLE"
    this.operation = "evaluate-buy-decision.getRuleAmount"
    this.ruleType = ruleType
  }
}

function getRuleAmount({ marketMetadata, type, required = true }) {
  const constraints = marketMetadata?.tradingRules?.constraints
  if (!Array.isArray(constraints)) {
    throw new LegacyPositionReducerBuyPolicyTradingRulesUnavailableError({
      ruleType: type,
    })
  }
  const matches = constraints.filter((rule) => rule.type === type)
  if (matches.length > 1) {
    throw new Error(`Exchange trading rule is ambiguous: ${type}`)
  }
  const [rule] = matches
  if (!rule || rule.status !== "SUPPORTED") {
    if (!required) {
      return undefined
    }
    throw new Error(`Required exchange trading rule is unavailable: ${type}`)
  }
  if (!rule.value || typeof rule.value.amount !== "string") {
    throw new Error(`Supported exchange trading rule has no amount: ${type}`)
  }
  assertPositiveDecimal({
    value: rule.value.amount,
    field: type,
  })
  return rule.value.amount
}

function validatePositionId({ cycleState }) {
  if (typeof cycleState?.positionId !== "string" || !cycleState.positionId.trim()) {
    throw new TypeError("Legacy Position Reducer BUY policy requires a stable positionId")
  }
}

function validateMarketPrice({ marketPrice }) {
  if (!marketPrice || typeof marketPrice.symbol !== "string" || !marketPrice.symbol.trim()) {
    throw new TypeError("Legacy Position Reducer BUY policy requires a market symbol")
  }
  assertPositiveDecimal({
    value: marketPrice.price,
    field: "marketPrice.price",
  })
}

function validatePairConfig({ pairConfig }) {
  if (!pairConfig || typeof pairConfig !== "object" || Array.isArray(pairConfig)) {
    throw new TypeError("Legacy Position Reducer BUY policy requires pairConfig")
  }
  assertPositiveDecimal({
    value: String(pairConfig.orderQuantity),
    field: "pairConfig.orderQuantity",
  })
  assertPositiveDecimal({
    value: String(pairConfig.priceStepPercent),
    field: "pairConfig.priceStepPercent",
  })
  if (compareDecimal({
    left: String(pairConfig.priceStepPercent),
    right: "100",
  }) >= 0) {
    throw new RangeError("pairConfig.priceStepPercent must be less than 100")
  }
  if (pairConfig.investment !== undefined) {
    assertPositiveDecimal({
      value: String(pairConfig.investment),
      field: "pairConfig.investment",
    })
  }
}

function validateMarketMetadata({ marketPrice, marketMetadata }) {
  if (!marketMetadata?.market || marketMetadata.market.symbol !== marketPrice.symbol) {
    throw new TypeError("Legacy Position Reducer BUY policy requires matching canonical market metadata")
  }
  if (typeof marketMetadata.orderType !== "string" || !marketMetadata.orderType.trim()) {
    throw new TypeError("Legacy Position Reducer BUY policy requires a configured orderType")
  }
  if (!Array.isArray(marketMetadata.tradingRules?.constraints)) {
    throw new LegacyPositionReducerBuyPolicyTradingRulesUnavailableError({
      ruleType: "NORMALIZED_COLLECTION",
    })
  }
}

function validateReadinessFlags({ strategyStopped, marketPaused, reconciliationComplete }) {
  if (typeof strategyStopped !== "boolean" ||
      typeof marketPaused !== "boolean" ||
      typeof reconciliationComplete !== "boolean") {
    throw new TypeError("Legacy Position Reducer BUY policy requires explicit strategy, market and reconciliation readiness flags")
  }
}

function validateRecoveryAccounting({
  recoveryPosition,
  cycleState,
  cumulativeNetSellProceeds,
  pendingBuyCommitment,
}) {
  const hasRecoveryPosition = recoveryPosition !== undefined && recoveryPosition !== null
  const recoverySpent = hasRecoveryPosition ? recoveryPosition.spent : "0"
  if (hasRecoveryPosition) {
    if (recoveryPosition.positionId !== cycleState.positionId) {
      throw new Error("Legacy Position Reducer Position identity does not match the current cycle ownership")
    }
    assertPositiveDecimal({
      value: recoveryPosition.quantity,
      field: "recoveryPosition.quantity",
    })
    assertPositiveDecimal({
      value: recoverySpent,
      field: "recoveryPosition.spent",
    })
  }
  assertNonNegativeDecimal({
    value: cumulativeNetSellProceeds,
    field: "cumulativeNetSellProceeds",
  })
  assertNonNegativeDecimal({
    value: pendingBuyCommitment,
    field: "pendingBuyCommitment",
  })
  if (!hasRecoveryPosition &&
      compareDecimal({
        left: cumulativeNetSellProceeds,
        right: "0",
      }) > 0) {
    throw new Error("Legacy Position Reducer has SELL proceeds without a recovery Position")
  }
  if (cycleState.status === "ACCUMULATING" &&
      compareDecimal({
        left: cumulativeNetSellProceeds,
        right: "0",
      }) > 0) {
    throw new Error("Legacy Position Reducer accumulating cycle cannot already contain SELL proceeds")
  }
  return {
    recoverySpent,
    hasRecoveryPosition,
  }
}

function getTradingRules({ marketMetadata }) {
  return {
    priceTickSize: getRuleAmount({
      marketMetadata,
      type: "PRICE_INCREMENT",
    }),
    quantityStepSize: getRuleAmount({
      marketMetadata,
      type: "QUANTITY_INCREMENT",
    }),
    minQuantity: getRuleAmount({
      marketMetadata,
      type: "MIN_QUANTITY",
    }),
    minNotional: getRuleAmount({
      marketMetadata,
      type: "MIN_NOTIONAL",
    }),
    minPrice: getRuleAmount({
      marketMetadata,
      type: "MIN_PRICE",
      required: false,
    }),
    maxPrice: getRuleAmount({
      marketMetadata,
      type: "MAX_PRICE",
      required: false,
    }),
    maxQuantity: getRuleAmount({
      marketMetadata,
      type: "MAX_QUANTITY",
      required: false,
    }),
    maxNotional: getRuleAmount({
      marketMetadata,
      type: "MAX_NOTIONAL",
      required: false,
    }),
  }
}

function validateInput({
  marketPrice,
  pairConfig,
  marketMetadata,
  recoveryPosition,
  cycleState,
  cumulativeNetSellProceeds,
  pendingBuyCommitment,
  activeOrders,
  strategyStopped,
  marketPaused,
  reconciliationComplete,
}) {
  validatePositionId({
    cycleState,
  })
  validateMarketPrice({
    marketPrice,
  })
  validatePairConfig({
    pairConfig,
  })
  validateMarketMetadata({
    marketPrice,
    marketMetadata,
  })
  validateReadinessFlags({
    strategyStopped,
    marketPaused,
    reconciliationComplete,
  })
  if (!Array.isArray(activeOrders)) {
    throw new TypeError("Legacy Position Reducer BUY policy activeOrders must be an array")
  }
  const recoveryAccounting = validateRecoveryAccounting({
    recoveryPosition,
    cycleState,
    cumulativeNetSellProceeds,
    pendingBuyCommitment,
  })
  return {
    ...recoveryAccounting,
    ...getTradingRules({
      marketMetadata,
    }),
  }
}

function createStopResult({ stopState, explanation }) {
  const stopDecision = createLegacyPositionReducerStopDecision({
    explanation,
  })
  const gated = applyLegacyPositionReducerStopGate({
    stopState,
    decision: stopDecision,
  })
  return Object.freeze({
    stopState: gated.stopState,
    stopDecision: gated.stopState.decision,
    decision: gated.decision,
  })
}

function createStopAndReconcileIfOrderExists({
  stopState,
  activeOrders,
  symbol,
  explanation,
}) {
  if (Array.isArray(activeOrders)) {
    const [existingOrder] = activeOrders.filter((order) =>
      order?.ownership?.strategyId === StrategyId.LEGACY_POSITION_REDUCER &&
      order?.market?.symbol === symbol &&
      typeof order.clientOrderId === "string" &&
      order.clientOrderId.trim(),
    )
    if (existingOrder) {
      return createLegacyPositionReducerStopAndReconcileDecision({
        stopState,
        orderIdentity: {
          clientOrderId: existingOrder.clientOrderId,
          ...(typeof existingOrder.brokerOrderId === "string" && existingOrder.brokerOrderId.trim()
            ? {
              brokerOrderId: existingOrder.brokerOrderId,
            }
            : {}),
        },
        explanation,
      })
    }
  }
  return createStopResult({
    stopState,
    explanation,
  })
}

function hasValidOrderOwnership({ order, cycleState }) {
  const expectedPurpose = order.side === "BUY" ? "RECOVERY_BUY" : "RECOVERY_SELL"
  return Boolean(
    order.ownership &&
    order.ownership.strategyId === StrategyId.LEGACY_POSITION_REDUCER &&
    order.ownership.cycleId === cycleState.cycleId &&
    order.ownership.positionId === cycleState.positionId &&
    typeof order.ownership.positionId === "string" &&
    order.ownership.positionId.trim() &&
    order.ownership.purpose === expectedPurpose
  )
}

function findBlockingOrders({ activeOrders, symbol, cycleState }) {
  if (!Array.isArray(activeOrders)) {
    throw new TypeError("Legacy Position Reducer activeOrders must be an array")
  }
  for (const order of activeOrders) {
    if (!order || typeof order !== "object" || Array.isArray(order) ||
        typeof order.market?.symbol !== "string" || !order.market.symbol.trim() ||
        !["BUY", "SELL"].includes(order.side) ||
        !ACTIVE_ORDER_STATUSES.has(order.status) ||
        !hasValidOrderOwnership({
          order,
          cycleState,
        })) {
      throw new Error("Legacy Position Reducer received a malformed, unowned or unsupported active-order snapshot")
    }
  }
  return activeOrders.filter((order) => order.market.symbol === symbol)
}

function createCycleReconciliationResult({ stopState, orderIdentity, explanation }) {
  if (orderIdentity?.clientOrderId) {
    return createLegacyPositionReducerStopAndReconcileDecision({
      stopState,
      orderIdentity,
      explanation,
    })
  }
  return createStopResult({
    stopState,
    explanation,
  })
}

function createWaitDecision({ stopState, previousDecision, order, reasonCode, explanation }) {
  const decision = createLegacyPositionReducerLifecycleDecision({
    outcome: LEGACY_POSITION_REDUCER_LIFECYCLE_OUTCOMES.WAIT,
    reasonCode,
    explanation,
    orderIdentity: {
      clientOrderId: order.clientOrderId,
      brokerOrderId: order.brokerOrderId,
    },
  })
  return applyLegacyPositionReducerLifecycleTransition({
    stopState,
    previousDecision,
    nextDecision: decision,
  })
}

function getOrderIdentity(order) {
  if (typeof order.clientOrderId !== "string" || !order.clientOrderId.trim()) {
    return undefined
  }
  return {
    clientOrderId: order.clientOrderId,
    ...(typeof order.brokerOrderId === "string" && order.brokerOrderId.trim()
      ? {
        brokerOrderId: order.brokerOrderId,
      }
      : {}),
  }
}

function resolveClosedOrUnresolvedCycle({ stopState, previousDecision, blockingOrders, cycleState }) {
  if (blockingOrders.length > 0) {
    const [order] = blockingOrders
    return createCycleReconciliationResult({
      stopState,
      orderIdentity: getOrderIdentity(order),
      explanation: "Legacy Position Reducer has an active order after its cycle became terminal or unresolved",
    })
  }
  const isClosed = cycleState.status === "CLOSED"
  const decision = createLegacyPositionReducerLifecycleDecision({
    outcome: LEGACY_POSITION_REDUCER_LIFECYCLE_OUTCOMES.BLOCK,
    reasonCode: isClosed ? "CYCLE_CLOSED" : "CYCLE_UNRESOLVED",
    explanation: isClosed
      ? "The prior Legacy Position Reducer cycle is closed; a distinct next-cycle state is required before another BUY"
      : "The Legacy Position Reducer cycle has an unresolved terminal SELL and cannot start another BUY",
  })
  return applyLegacyPositionReducerLifecycleTransition({
    stopState,
    previousDecision,
    nextDecision: decision,
  })
}

function validateSubmittedCycleActiveOrders({ stopState, identity, blockingOrders }) {
  const matchingOrders = blockingOrders.filter((order) =>
    order.clientOrderId === identity.clientOrderId)
  const concurrentBuyOrders = blockingOrders.filter((order) => order.side === "BUY")
  const unexpectedOrders = blockingOrders.filter((order) =>
    order.side !== "BUY" && order.clientOrderId !== identity.clientOrderId)
  const validConcurrentBuyOrders = concurrentBuyOrders.length <= 1 &&
    concurrentBuyOrders.every((order) =>
      ["OPEN", "PARTIALLY_FILLED"].includes(order.status) &&
      typeof order.brokerOrderId === "string" &&
      order.brokerOrderId.trim().length > 0)
  if (unexpectedOrders.length > 0 ||
      matchingOrders.length > 1 ||
      !validConcurrentBuyOrders) {
    return {
      result: createCycleReconciliationResult({
        stopState,
        orderIdentity: identity,
        explanation: "Legacy Position Reducer cycle must have at most one active BUY alongside its one active SELL",
      }),
    }
  }
  return { matchingOrders }
}

function validateSubmittedCycleSellOrder({ stopState, identity, order }) {
  if (order.side !== "SELL" ||
      (identity.brokerOrderId !== undefined &&
       order.brokerOrderId !== undefined &&
       identity.brokerOrderId !== order.brokerOrderId)) {
    return createCycleReconciliationResult({
      stopState,
      orderIdentity: identity,
      explanation: "Legacy Position Reducer active order identity conflicts with the cycle's single SELL identity",
    })
  }
  if (["PENDING", "UNKNOWN"].includes(order.status) ||
      typeof order.brokerOrderId !== "string" ||
      !order.brokerOrderId.trim()) {
    const brokerOrderId = order.brokerOrderId ?? identity.brokerOrderId
    return createCycleReconciliationResult({
      stopState,
      orderIdentity: {
        clientOrderId: identity.clientOrderId,
        ...(brokerOrderId ? { brokerOrderId } : {}),
      },
      explanation: "Legacy Position Reducer cycle SELL acknowledgement or execution outcome remains unresolved",
    })
  }
  if (!["OPEN", "PARTIALLY_FILLED"].includes(order.status)) {
    return createCycleReconciliationResult({
      stopState,
      orderIdentity: identity,
      explanation: "Legacy Position Reducer cycle SELL has an unsupported active-order state",
    })
  }
  return null
}

function resolveSubmittedCycleSell({ stopState, previousDecision, blockingOrders, cycleState }) {
  const identity = cycleState.sellOrderIdentity
  const activeOrderResult = validateSubmittedCycleActiveOrders({
    stopState,
    identity,
    blockingOrders,
  })
  if (activeOrderResult.result) {
    return activeOrderResult.result
  }
  const { matchingOrders } = activeOrderResult
  if (matchingOrders.length === 0) {
    return createCycleReconciliationResult({
      stopState,
      orderIdentity: identity,
      explanation: "Legacy Position Reducer cycle records a submitted SELL but the active-order snapshot has no authoritative terminal result",
    })
  }
  const [order] = matchingOrders
  const invalidOrderResult = validateSubmittedCycleSellOrder({
    stopState,
    identity,
    order,
  })
  if (invalidOrderResult) {
    return invalidOrderResult
  }
  return createWaitDecision({
    stopState,
    previousDecision,
    order,
    reasonCode: "WAIT_FOR_EXISTING_RS_SELL",
    explanation: "The cycle's one active SELL remains live while the single BUY continues filling; a confirmed BUY fill triggers SELL recalculation",
  })
}

function resolveAccumulatingCycle({ stopState, previousDecision, blockingOrders }) {
  const sellOrder = blockingOrders.find((order) => order.side === "SELL")
  if (sellOrder) {
    return createCycleReconciliationResult({
      stopState,
      orderIdentity: getOrderIdentity(sellOrder),
      explanation: "Legacy Position Reducer has a SELL order that was not recorded in the cycle's one-SELL state",
    })
  }
  if (blockingOrders.length === 0) {
    return undefined
  }
  if (blockingOrders.length > 1) {
    const [order] = blockingOrders
    return createCycleReconciliationResult({
      stopState,
      orderIdentity: getOrderIdentity(order),
      explanation: "Legacy Position Reducer has multiple active BUY orders in one cycle",
    })
  }
  const [order] = blockingOrders
  if (["PENDING", "UNKNOWN"].includes(order.status) ||
      typeof order.brokerOrderId !== "string" ||
      !order.brokerOrderId.trim()) {
    return createCycleReconciliationResult({
      stopState,
      orderIdentity: getOrderIdentity(order),
      explanation: "Legacy Position Reducer BUY submission or acknowledgement outcome is unresolved",
    })
  }
  if (typeof order.clientOrderId !== "string" || !order.clientOrderId.trim()) {
    return createStopResult({
      stopState,
      explanation: "Legacy Position Reducer active BUY has no original clientOrderId",
    })
  }
  return createWaitDecision({
    stopState,
    previousDecision,
    order,
    reasonCode: "WAIT_FOR_EXISTING_RS_BUY",
    explanation: "An existing acknowledged Legacy Position Reducer BUY must reach an authoritative terminal state before another tranche is considered",
  })
}

function resolveExistingOrder({
  stopState,
  previousDecision,
  activeOrders,
  symbol,
  cycleState,
}) {
  const blockingOrders = findBlockingOrders({
    activeOrders,
    symbol,
    cycleState,
  })
  if (["UNRESOLVED", "CLOSED"].includes(cycleState.status)) {
    return resolveClosedOrUnresolvedCycle({
      stopState,
      previousDecision,
      blockingOrders,
      cycleState,
    })
  }
  if (["SELL_SUBMITTED", "RECONCILIATION_REQUIRED"].includes(cycleState.status)) {
    return resolveSubmittedCycleSell({
      stopState,
      previousDecision,
      blockingOrders,
      cycleState,
    })
  }
  if (cycleState.status === "ACCUMULATING") {
    return resolveAccumulatingCycle({
      stopState,
      previousDecision,
      blockingOrders,
    })
  }
  return createStopResult({
    stopState,
    explanation: "Legacy Position Reducer cycle has an unsupported lifecycle status",
  })
}

function getReadinessBlock({ strategyStopped, marketPaused, reconciliationComplete }) {
  if (strategyStopped) {
    return {
      outcome: LEGACY_POSITION_REDUCER_LIFECYCLE_OUTCOMES.BLOCK,
      reasonCode: "STRATEGY_STOPPED",
      explanation: "Legacy Position Reducer is stopped by its operator and may not create a new BUY",
    }
  }
  if (marketPaused) {
    return {
      outcome: LEGACY_POSITION_REDUCER_LIFECYCLE_OUTCOMES.BLOCK,
      reasonCode: "MARKET_PAUSED",
      explanation: "The market is paused and Legacy Position Reducer may not create a new BUY",
    }
  }
  if (!reconciliationComplete) {
    return {
      outcome: LEGACY_POSITION_REDUCER_LIFECYCLE_OUTCOMES.WAIT,
      reasonCode: "RECONCILIATION_INCOMPLETE",
      explanation: "Legacy Position Reducer cannot create a new BUY while order, fill, inventory or reservation reconciliation is incomplete",
    }
  }
  return undefined
}

function createBuyPlan({ marketPrice, pairConfig, rules, hasRecoveryPosition, lastBuyPrice }) {
  if (hasRecoveryPosition && lastBuyPrice === undefined) {
    throw new Error("Active Legacy Position Reducer Position requires reconciled completed-BUY VWAP before the next standing BUY")
  }
  const referencePrice = hasRecoveryPosition ? lastBuyPrice : marketPrice.price
  assertPositiveDecimal({
    value: referencePrice,
    field: "lastBuyPrice",
  })
  const buyPrice = calculateInitialBuyPrice({
    lastTradePrice: referencePrice,
    priceStepPercent: String(pairConfig.priceStepPercent),
    priceTickSize: rules.priceTickSize,
  }).price
  const buyQuantity = roundDecimalToIncrement({
    value: String(pairConfig.orderQuantity),
    increment: rules.quantityStepSize,
    direction: "down",
  })
  const buyNotional = multiplyDecimal({
    left: buyPrice,
    right: buyQuantity,
  })
  return {
    hasRecoveryPosition,
    buyPrice,
    buyQuantity,
    buyNotional,
  }
}

function getBuyFilterReason({ plan, rules, limits }) {
  if (compareDecimal({
    left: plan.buyQuantity,
    right: "0",
  }) <= 0) {
    return "QUANTITY_INCREMENT"
  }
  if (!limits.quantityMeetsMinimum) {
    return "MIN_QUANTITY"
  }
  if (!limits.notionalMeetsMinimum) {
    return "MIN_NOTIONAL"
  }
  if (!limits.quantityWithinMaximum) {
    return "MAX_QUANTITY"
  }
  if (!limits.notionalWithinMaximum) {
    return "MAX_NOTIONAL"
  }
  if (rules.minPrice && compareDecimal({
    left: plan.buyPrice,
    right: rules.minPrice,
  }) < 0) {
    return "MIN_PRICE"
  }
  return "MAX_PRICE"
}

function evaluateBuyExchangeFilters({ plan, rules }) {
  const quantityMeetsMinimum = compareDecimal({
    left: plan.buyQuantity,
    right: rules.minQuantity,
  }) >= 0
  const notionalMeetsMinimum = compareDecimal({
    left: plan.buyNotional,
    right: rules.minNotional,
  }) >= 0
  const quantityWithinMaximum = !rules.maxQuantity ||
    compareDecimal({
      left: plan.buyQuantity,
      right: rules.maxQuantity,
    }) <= 0
  const notionalWithinMaximum = !rules.maxNotional ||
    compareDecimal({
      left: plan.buyNotional,
      right: rules.maxNotional,
    }) <= 0
  const priceWithinFilters =
    (!rules.minPrice || compareDecimal({
      left: plan.buyPrice,
      right: rules.minPrice,
    }) >= 0) &&
    (!rules.maxPrice || compareDecimal({
      left: plan.buyPrice,
      right: rules.maxPrice,
    }) <= 0)

  if (quantityMeetsMinimum && notionalMeetsMinimum &&
      quantityWithinMaximum && notionalWithinMaximum && priceWithinFilters) {
    return undefined
  }
  return getBuyFilterReason({
    plan,
    rules,
    limits: {
      quantityMeetsMinimum,
      notionalMeetsMinimum,
      quantityWithinMaximum,
      notionalWithinMaximum,
      priceWithinFilters,
    },
  })
}

function isInvestmentLimitExceeded({ investment, recoverySpent, cumulativeNetSellProceeds, pendingBuyCommitment, buyNotional }) {
  if (investment === undefined) {
    return false
  }
  const outstandingRecovery = maxDecimal({
    left: "0",
    right: subtractDecimal({
      left: recoverySpent,
      right: cumulativeNetSellProceeds,
    }),
  })
  const committedExposure = addDecimal({
    left: outstandingRecovery,
    right: pendingBuyCommitment,
  })
  const proposedExposure = addDecimal({
    left: committedExposure,
    right: buyNotional,
  })
  return compareDecimal({
    left: proposedExposure,
    right: String(investment),
  }) > 0
}

function createBuyDisposition({ reason, plan, rules, pairConfig }) {
  if (reason === "QUANTITY_INCREMENT") {
    return Object.freeze({
      status: "EXCHANGE_CONSTRAINED_BUY",
      reason,
      configuredQuantity: String(pairConfig.orderQuantity),
      quantityStepSize: rules.quantityStepSize,
    })
  }
  return Object.freeze({
    status: "EXCHANGE_CONSTRAINED_BUY",
    reason,
    price: plan.buyPrice,
    quantity: plan.buyQuantity,
    notional: plan.buyNotional,
    minimumQuantity: rules.minQuantity,
    minimumNotional: rules.minNotional,
    ...(rules.minPrice ? { minimumPrice: rules.minPrice } : {}),
    ...(rules.maxPrice ? { maximumPrice: rules.maxPrice } : {}),
    ...(rules.maxQuantity ? { maximumQuantity: rules.maxQuantity } : {}),
    ...(rules.maxNotional ? { maximumNotional: rules.maxNotional } : {}),
  })
}

function createLifecycleResult({ stopState, previousDecision, decision, action, buyDisposition }) {
  const gated = applyLegacyPositionReducerLifecycleTransition({
    stopState,
    previousDecision,
    nextDecision: decision,
  })
  return Object.freeze({
    stopState: gated.stopState,
    ...(gated.stopState.status === "STOPPED" ? { stopDecision: gated.stopState.decision } : {}),
    decision: gated.decision,
    ...(gated.decision.outcome === LEGACY_POSITION_REDUCER_LIFECYCLE_OUTCOMES.SUBMIT && action
      ? { action }
      : {}),
    ...(buyDisposition ? { buyDisposition } : {}),
  })
}

function assertStopStateProvided({ stopState }) {
  if (!stopState) {
    throw new TypeError("Legacy Position Reducer BUY policy requires a valid STOP state")
  }
}

function createBuyFailureResult({ stopState, activeOrders, marketPrice, error }) {
  const explanation = error instanceof Error && error.message
    ? `Legacy Position Reducer BUY policy failed closed: ${error.message}`
    : "Legacy Position Reducer BUY policy encountered an unmodeled condition"
  const failure = new LegacyPositionReducerBuyPolicyEvaluationError({
    symbol: marketPrice?.symbol,
    cause: error,
  })
  const result = createStopAndReconcileIfOrderExists({
    stopState,
    activeOrders,
    symbol: marketPrice?.symbol,
    explanation,
  })
  return Object.freeze({
    ...result,
    failure,
  })
}

/**
 * Evaluate one LPR BUY tranche using the established Conservative cadence,
 * configured orderQuantity, percentage-below-reference pricing and exchange
 * tick/step checks. This function is pure: it creates an intent decision only.
 *
 * activeOrders must contain only orders already resolved as owned by this LPR
 * market/cycle through OrderRegistry ownership, including matching strategyId,
 * purpose, positionId and cycleId. Shared account balance and
 * aggregate reservations remain the Trading Engine allocator's responsibility.
 *
 * @param {object} input Pure market, pair, recovery accounting, order and STOP snapshots.
 * @param {{positionId: string, quantity: string, spent: string}} [input.recoveryPosition] Reconciled recovery Position snapshot; its identity must match cycleState.positionId.
 * @returns {object} Immutable lifecycle decision and optional BUY intent.
 */
function getExistingOrderResult({
  stopState,
  previousDecision,
  activeOrders,
  marketPrice,
  cycleState,
}) {
  assertLegacyPositionReducerCycleState({
    state: cycleState,
  })
  const existingOrderResult = resolveExistingOrder({
    stopState,
    previousDecision,
    activeOrders,
    symbol: marketPrice?.symbol,
    cycleState,
  })
  if (existingOrderResult) {
    if (existingOrderResult.stopState.status === "STOPPED") {
      return Object.freeze({
        ...existingOrderResult,
        ...(existingOrderResult.decision.outcome === LEGACY_POSITION_REDUCER_LIFECYCLE_OUTCOMES.BLOCK
          ? {
            stopDecision: existingOrderResult.stopState.decision,
          }
          : {}),
      })
    }
    return existingOrderResult
  }
  if (stopState.status !== "STOPPED") {
    return undefined
  }
  const gated = applyLegacyPositionReducerStopGate({
    stopState,
  })
  return Object.freeze({
    stopState: gated.stopState,
    stopDecision: gated.stopState.decision,
    decision: gated.decision,
  })
}

function getPendingBuyCommitmentResult({ stopState, pendingBuyCommitment } = {}) {
  if (compareDecimal({
    left: pendingBuyCommitment,
    right: "0",
  }) <= 0) {
    return undefined
  }
  return {
    result: createStopResult({
      stopState,
      explanation: "Legacy Position Reducer has an unresolved BUY commitment without an identifiable active order",
    }),
  }
}

function evaluateBuyReadiness({
  stopState,
  previousDecision,
  marketPrice,
  pairConfig,
  marketMetadata,
  recoveryPosition,
  cycleState,
  cumulativeNetSellProceeds,
  pendingBuyCommitment,
  activeOrders,
  strategyStopped,
  marketPaused,
  reconciliationComplete,
}) {
  const rules = validateInput({
    marketPrice,
    pairConfig,
    marketMetadata,
    recoveryPosition,
    cycleState,
    cumulativeNetSellProceeds,
    pendingBuyCommitment,
    activeOrders,
    strategyStopped,
    marketPaused,
    reconciliationComplete,
  })
  const pendingCommitmentResult = getPendingBuyCommitmentResult({
    stopState,
    pendingBuyCommitment,
  })
  if (pendingCommitmentResult) {
    return pendingCommitmentResult
  }
  const readinessBlock = getReadinessBlock({
    strategyStopped,
    marketPaused,
    reconciliationComplete,
  })
  if (readinessBlock) {
    const decision = createLegacyPositionReducerLifecycleDecision({
      outcome: readinessBlock.outcome,
      reasonCode: readinessBlock.reasonCode,
      explanation: readinessBlock.explanation,
    })
    return {
      result: createLifecycleResult({
        stopState,
        previousDecision,
        decision,
      }),
    }
  }
  return {
    rules,
  }
}

function getBuyExchangeFilterResult({ stopState, previousDecision, filterReason, plan, rules, pairConfig } = {}) {
  if (!filterReason) {
    return undefined
  }
  const decision = createLegacyPositionReducerLifecycleDecision({
    outcome: LEGACY_POSITION_REDUCER_LIFECYCLE_OUTCOMES.BLOCK,
    reasonCode: "BUY_EXCHANGE_FILTER_REJECTED",
    explanation: `Legacy Position Reducer BUY is outside the current exchange filters: ${filterReason}`,
  })
  return {
    result: createLifecycleResult({
      stopState,
      previousDecision,
      decision,
      buyDisposition: createBuyDisposition({
        reason: filterReason,
        plan,
        rules,
        pairConfig,
      }),
    }),
  }
}

function getBuyInvestmentLimitResult({
  stopState,
  previousDecision,
  pairConfig,
  recoverySpent,
  cumulativeNetSellProceeds,
  pendingBuyCommitment,
  buyNotional,
} = {}) {
  if (!isInvestmentLimitExceeded({
    investment: pairConfig.investment,
    recoverySpent,
    cumulativeNetSellProceeds,
    pendingBuyCommitment,
    buyNotional,
  })) {
    return undefined
  }
  const decision = createLegacyPositionReducerLifecycleDecision({
    outcome: LEGACY_POSITION_REDUCER_LIFECYCLE_OUTCOMES.BLOCK,
    reasonCode: "INVESTMENT_LIMIT_REACHED",
    explanation: "Legacy Position Reducer's own per-pair investment limit blocks another BUY tranche",
  })
  return {
    result: createLifecycleResult({
      stopState,
      previousDecision,
      decision,
    }),
  }
}

function evaluateBuyCandidate({
  stopState,
  previousDecision,
  marketPrice,
  pairConfig,
  rules,
  cumulativeNetSellProceeds,
  pendingBuyCommitment,
  lastBuyPrice,
}) {
  const plan = createBuyPlan({
    marketPrice,
    pairConfig,
    rules,
    hasRecoveryPosition: rules.hasRecoveryPosition,
    lastBuyPrice,
  })
  const filterReason = evaluateBuyExchangeFilters({
    plan,
    rules,
  })
  const filterResult = getBuyExchangeFilterResult({
    stopState,
    previousDecision,
    filterReason,
    plan,
    rules,
    pairConfig,
  })
  if (filterResult) {
    return filterResult
  }
  const investmentLimitResult = getBuyInvestmentLimitResult({
    stopState,
    previousDecision,
    pairConfig,
    recoverySpent: rules.recoverySpent,
    cumulativeNetSellProceeds,
    pendingBuyCommitment,
    buyNotional: plan.buyNotional,
  })
  if (investmentLimitResult) {
    return investmentLimitResult
  }
  return {
    plan,
  }
}

function createBuySubmitResult({
  stopState,
  previousDecision,
  marketMetadata,
  cycleState,
  plan,
}) {
  const decision = createLegacyPositionReducerLifecycleDecision({
    outcome: LEGACY_POSITION_REDUCER_LIFECYCLE_OUTCOMES.SUBMIT,
    reasonCode: "BUY_TRANCHE_ELIGIBLE",
    explanation: "Legacy Position Reducer BUY tranche passed its pure policy and exchange-filter checks",
  })
  return createLifecycleResult({
    stopState,
    previousDecision,
    decision,
    action: Object.freeze({
      side: "BUY",
      purpose: "RECOVERY_BUY",
      cycleId: cycleState.cycleId,
      positionId: cycleState.positionId,
      type: marketMetadata.orderType,
      price: plan.buyPrice,
      quantity: plan.buyQuantity,
      notional: plan.buyNotional,
      reason: plan.hasRecoveryPosition ? "NEXT_STANDING_BUY" : "INITIAL_BUY",
    }),
  })
}

/**
 * Evaluate one LPR BUY tranche using the established Conservative cadence,
 * configured orderQuantity, percentage-below-reference pricing and exchange
 * tick/step checks. This function is pure: it creates an intent decision only.
 *
 * activeOrders must contain only orders already resolved as owned by this LPR
 * market/cycle through OrderRegistry ownership. Shared account balance and
 * aggregate reservations remain the Trading Engine allocator's responsibility.
 *
 * @param {object} input Pure market, pair, recovery accounting, order and STOP snapshots.
 * @returns {object} Immutable lifecycle decision and optional BUY intent.
 */
function evaluateReadyLegacyPositionReducerBuyDecision({
  stopState,
  previousDecision,
  marketPrice,
  pairConfig,
  marketMetadata,
  recoveryPosition,
  cycleState,
  cumulativeNetSellProceeds,
  pendingBuyCommitment,
  activeOrders,
  strategyStopped,
  marketPaused,
  reconciliationComplete,
  lastBuyPrice,
} = {}) {
  const readiness = evaluateBuyReadiness({
    stopState,
    previousDecision,
    marketPrice,
    pairConfig,
    marketMetadata,
    recoveryPosition,
    cycleState,
    cumulativeNetSellProceeds,
    pendingBuyCommitment,
    activeOrders,
    strategyStopped,
    marketPaused,
    reconciliationComplete,
  })
  if (readiness.result) {
    return readiness.result
  }
  const candidate = evaluateBuyCandidate({
    stopState,
    previousDecision,
    marketPrice,
    pairConfig,
    rules: readiness.rules,
    cumulativeNetSellProceeds,
    pendingBuyCommitment,
    lastBuyPrice,
  })
  if (candidate.result) {
    return candidate.result
  }
  return createBuySubmitResult({
    stopState,
    previousDecision,
    marketMetadata,
    cycleState,
    plan: candidate.plan,
  })
}

function evaluateBuyDecisionCore(options) {
  const existingOrderResult = getExistingOrderResult({
    stopState: options.stopState,
    previousDecision: options.previousDecision,
    activeOrders: options.activeOrders,
    marketPrice: options.marketPrice,
    cycleState: options.cycleState,
  })
  if (existingOrderResult) {
    return existingOrderResult
  }
  return evaluateReadyLegacyPositionReducerBuyDecision(options)
}

function normalizeBuyPolicyOptions(options = {}) {
  return {
    ...options,
    cumulativeNetSellProceeds: options.cumulativeNetSellProceeds === undefined
      ? "0"
      : options.cumulativeNetSellProceeds,
    pendingBuyCommitment: options.pendingBuyCommitment === undefined
      ? "0"
      : options.pendingBuyCommitment,
    activeOrders: options.activeOrders === undefined ? [] : options.activeOrders,
  }
}

function createBuyPolicyFailure({ options, error }) {
  return createBuyFailureResult({
    stopState: options.stopState,
    activeOrders: options.activeOrders,
    marketPrice: options.marketPrice,
    error,
  })
}

export function evaluateLegacyPositionReducerBuyDecision(options = {}) {
  const policyOptions = normalizeBuyPolicyOptions(options)
  try {
    assertStopStateProvided({
      stopState: policyOptions.stopState,
    })
  } catch (cause) {
    throw new LegacyPositionReducerBuyPolicyEvaluationError({
      symbol: policyOptions.marketPrice?.symbol,
      cause,
    })
  }
  try {
    return evaluateBuyDecisionCore(policyOptions)
  } catch (error) {
    return createBuyPolicyFailure({
      options: policyOptions,
      error,
    })
  }
}
