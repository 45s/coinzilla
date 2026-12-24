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
import {
  createRawTransitionSnapshotDiagnostic,
  createValidatedTransitionSnapshotDiagnostic,
} from "./transition-snapshot-diagnostic-data.js"
import {
  createOrderActionDiagnostic,
  getAuthorizationFailure,
} from "./transition-policy-diagnostic-data.js"
import {
  traceAuthorizationInput,
  traceAuthorizationOutput,
  traceBuyPolicyInput,
  traceBuyPolicyOutput,
  traceSellPolicyInput,
  traceSellPolicyOutput,
  traceSubmissionInvoke,
  traceSubmissionResult,
  traceTransitionError,
  traceTransitionInput,
  traceTransitionStart,
} from "./transition-diagnostic-tracing.js"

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

function createSellOrderEligibilityGates({
  partiallyFilledRecoveryBuyCount,
  blockingActiveOrderCount,
  blockingOrderSides,
} = {}) {
  return [
    {
      code: "BLOCKING_ACTIVE_ORDERS_ABSENT",
      passed: blockingActiveOrderCount === 0,
      reason: blockingActiveOrderCount === 0
        ? null
        : `${blockingActiveOrderCount} blocking active order(s) are present (${blockingOrderSides.map((side) => `active ${side} order`).join(", ")}); SELL requires no blocking active orders.`,
    },
    {
      code: "AT_MOST_ONE_PARTIALLY_FILLED_RECOVERY_BUY",
      passed: partiallyFilledRecoveryBuyCount <= 1,
      reason: partiallyFilledRecoveryBuyCount <= 1
        ? null
        : `${partiallyFilledRecoveryBuyCount} partially filled recovery BUY orders are active; SELL permits at most 1.`,
    },
  ]
}

function createSellCycleEligibilityGates({ snapshot } = {}) {
  const cycleStatus = snapshot.cycleState?.status ?? "MISSING"
  return [{
    code: "CYCLE_ACCUMULATING",
    passed: cycleStatus === "ACCUMULATING",
    reason: cycleStatus === "ACCUMULATING"
      ? null
      : `Recovery cycle status is ${cycleStatus}; SELL requires ACCUMULATING.`,
  }]
}

function createSellRuntimeEligibilityGates({ snapshot } = {}) {
  return [
    {
      code: "STRATEGY_RUNNING",
      passed: snapshot.strategyStopped === false,
      reason: snapshot.strategyStopped === false
        ? null
        : `strategyStopped is ${snapshot.strategyStopped}; SELL requires false.`,
    },
    {
      code: "SELL_ADMISSION_OPEN",
      passed: snapshot.sellAdmissionBlocked === false,
      reason: snapshot.sellAdmissionBlocked === false
        ? null
        : `sellAdmissionBlocked is ${snapshot.sellAdmissionBlocked}; SELL requires false.`,
    },
    {
      code: "MARKET_UNPAUSED",
      passed: snapshot.marketPaused === false,
      reason: snapshot.marketPaused === false
        ? null
        : `marketPaused is ${snapshot.marketPaused}; SELL requires false.`,
    },
    {
      code: "RECONCILIATION_COMPLETE",
      passed: snapshot.reconciliationComplete === true,
      reason: snapshot.reconciliationComplete === true
        ? null
        : `reconciliationComplete is ${snapshot.reconciliationComplete}; SELL requires true.`,
    },
  ]
}

function createSellInventoryEligibilityGate({ recoveryInventoryPresent, recoveryQuantity }) {
  return {
    code: "RECOVERY_INVENTORY_PRESENT",
    passed: recoveryInventoryPresent,
    reason: recoveryInventoryPresent
      ? null
      : `recovery inventory quantity is ${recoveryQuantity}; SELL requires a positive quantity.`,
  }
}

function createSellEligibilityReason(failedGates) {
  if (failedGates.length === 0) {
    return "SELL is eligible: all order, cycle, admission, reconciliation and inventory gates passed."
  }
  const reasons = failedGates.map(({ code, reason }) => {
    if (code === "BLOCKING_ACTIVE_ORDERS_ABSENT") {
      return reason.replace("blocking active order(s) are present", "blocking active order(s):")
        .replace("; SELL requires no blocking active orders", "")
    }
    if (code === "AT_MOST_ONE_PARTIALLY_FILLED_RECOVERY_BUY") {
      return reason.replace("are active; SELL permits at most 1", "active; maximum is 1")
    }
    if (code === "CYCLE_ACCUMULATING") {
      return reason.replace("Recovery cycle status is", "cycle status is")
    }
    if (code === "STRATEGY_RUNNING") {
      return reason.replace("strategyStopped is", "strategyStopped=")
        .replace("; SELL requires false", "")
    }
    if (code === "SELL_ADMISSION_OPEN") {
      return reason.replace("sellAdmissionBlocked is", "sellAdmissionBlocked=")
        .replace("; SELL requires false", "")
    }
    if (code === "MARKET_UNPAUSED") {
      return reason.replace("marketPaused is", "marketPaused=")
        .replace("; SELL requires false", "")
    }
    if (code === "RECONCILIATION_COMPLETE") {
      return reason.replace("reconciliationComplete is", "reconciliationComplete=")
        .replace("; SELL requires true", "")
    }
    if (code === "RECOVERY_INVENTORY_PRESENT") {
      return reason.replace("recovery inventory quantity is", "recovery quantity=")
        .replace("; SELL requires a positive quantity", " (must be positive)")
    }
    return reason
  }).join("; ")
  return `SELL blocked: ${reasons}.`
}

function resolveSellEligibility({ snapshot }) {
  const partiallyFilledRecoveryBuyOrders = snapshot.activeOrders.filter((order) =>
    order.side === "BUY" &&
    order.ownership?.strategyId === StrategyId.LEGACY_POSITION_REDUCER &&
    order.status === "PARTIALLY_FILLED")
  const blockingActiveOrders = snapshot.activeOrders.filter((order) =>
    order.side !== "BUY" ||
    order.ownership?.strategyId !== StrategyId.LEGACY_POSITION_REDUCER ||
    order.status !== "PARTIALLY_FILLED")
  const recoveryInventoryPresent = hasRecoveryInventory({
    recoveryPosition: snapshot.recoveryPosition,
  })
  const recoveryQuantity = snapshot.recoveryPosition?.quantity ?? "missing"
  const gates = [
    ...createSellOrderEligibilityGates({
      partiallyFilledRecoveryBuyCount: partiallyFilledRecoveryBuyOrders.length,
      blockingActiveOrderCount: blockingActiveOrders.length,
      blockingOrderSides: [...new Set(blockingActiveOrders.map((order) => order.side))],
    }),
    ...createSellCycleEligibilityGates({ snapshot }),
    ...createSellRuntimeEligibilityGates({ snapshot }),
    createSellInventoryEligibilityGate({
      recoveryInventoryPresent,
      recoveryQuantity,
    }),
  ]
  const failedGates = gates.filter((gate) => !gate.passed)
  return {
    eligible: failedGates.length === 0,
    reasonCode: failedGates.length === 0
      ? "SELL_ELIGIBLE"
      : "SELL_ELIGIBILITY_GATES_NOT_MET",
    failedGates: failedGates.map(({ code }) => code),
    reason: createSellEligibilityReason(failedGates),
  }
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
    lifecycleDecision,
  })
  const authorizationFailure = getAuthorizationFailure({ authorization })
  if (authorizationFailure) {
    return authorizationFailure
  }
  traceSubmissionInvoke({
    logger,
    input,
    action,
    lifecycleDecision,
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
    lifecycleDecision,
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
    reason: sellDecision.decision?.explanation ?? sellDecision.decision?.reason ??
      "The SELL policy returned no executable SELL action.",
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
    reasonCode: sellDecision.decision?.reasonCode ?? null,
    reason: sellDecision.decision?.explanation ?? sellDecision.decision?.reason ?? null,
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

function traceBlockedBuyDecision({ logger, input, buyDecision, branch }) {
  const decision = buyDecision.decision ?? {}
  logger?.debug?.({
    message: "LPR_ORDER_TRACE buy_decision.blocked",
    symbol: input.symbol,
    outcome: decision.outcome ?? "NO_DECISION",
    reasonCode: decision.reasonCode ?? "NO_BUY_ACTION",
    reason: decision.explanation ?? decision.reason ??
      "The BUY policy returned no executable BUY action.",
    explanation: decision.explanation ?? null,
    branch,
  })
}

function traceCreatedBuyAction({ logger, input, buyDecision, action }) {
  const decision = buyDecision.decision ?? {}
  logger?.debug?.({
    message: "LPR_ORDER_TRACE buy_action.created",
    symbol: input.symbol,
    action: createOrderActionDiagnostic({ action }),
    reasonCode: decision.reasonCode ?? null,
    reason: decision.explanation ?? decision.reason ?? null,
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
  const action = createBuyAction({ buyDecision })
  if (!action) {
    traceBlockedBuyDecision({
      logger,
      input,
      buyDecision,
      branch,
    })
    return buyDecision
  }
  traceCreatedBuyAction({
    logger,
    input,
    buyDecision,
    action,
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
    ...createRawTransitionSnapshotDiagnostic({
      input,
      snapshot: rawSnapshot,
    }),
  })
  const snapshot = validateSnapshot(rawSnapshot)
  const sellEligibility = resolveSellEligibility({ snapshot })
  logger?.debug?.({
    message: "LPR_ORDER_TRACE snapshot.output",
    symbol: input.symbol,
    ...createValidatedTransitionSnapshotDiagnostic({
      snapshot,
      sellEligibility,
    }),
  })
  return {
    snapshot,
    sellEligibility,
  }
}

async function evaluateTransitionSnapshot(options) {
  const { logger, input, snapshot, sellEligibility } = options
  if (sellEligibility.eligible) {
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
    reasonCode: "SELL_ELIGIBILITY_GATES_NOT_MET",
    reason: sellEligibility.reason,
    failedGates: sellEligibility.failedGates,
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
