import {
  assertDecimalString,
  compareDecimal,
  maxDecimal,
  multiplyDecimal,
  roundDecimalToIncrement,
} from "@coinzilla/utils"
import { calculateLegacyPositionReducerSellPlan } from "./calculate-sell-plan.js"
import { assertLegacyPositionReducerCycleState } from "./cycle-state.js"
import { createLegacyPositionReducerLifecycleDecision } from "./lifecycle-decision.js"
import {
  LegacyPositionReducerSellPolicyEvaluationError,
  LegacyPositionReducerTransitionError,
  LEGACY_POSITION_REDUCER_TRANSITION_ERROR_CODES,
} from "./transition-error.js"
import {
  assertLegacyPositionReducerStopState,
  createLegacyPositionReducerStopDecision,
  latchLegacyPositionReducerStop,
} from "./stop-decision.js"

const REQUIRED_FILTERS = Object.freeze([
  "PRICE_INCREMENT",
  "QUANTITY_INCREMENT",
  "MIN_QUANTITY",
  "MIN_NOTIONAL",
])

function readFilterAmount({
  constraints,
  type,
  required = false
}) {
  const rule = constraints.get(type)
  if (!rule || rule.status !== "SUPPORTED") {
    if (required) {
      throw new Error(`Required Legacy Position Reducer exchange filter is unavailable: ${type}`)
    }
    return undefined
  }
  const amount = rule.value?.amount
  assertDecimalString({
    value: amount,
    field: type,
  })
  if (compareDecimal({
    left: amount,
    right: "0",
  }) <= 0) {
    throw new RangeError(`Legacy Position Reducer exchange filter must be positive: ${type}`)
  }
  return amount
}

class LegacyPositionReducerSellPolicyTradingRulesUnavailableError extends LegacyPositionReducerTransitionError {
  constructor() {
    super({
      message: "Legacy Position Reducer SELL policy requires normalized tradingRules.constraints",
      code: LEGACY_POSITION_REDUCER_TRANSITION_ERROR_CODES.SELL_POLICY_TRADING_RULES_UNAVAILABLE,
      stage: "LPR_SELL_POLICY_EVALUATION",
      operation: "resolveExchangeFilters",
    })
    this.name = "LegacyPositionReducerSellPolicyTradingRulesUnavailableError"
  }
}

function resolveExchangeFilters({ marketMetadata }) {
  const rules = marketMetadata?.tradingRules?.constraints
  if (!Array.isArray(rules)) {
    throw new LegacyPositionReducerSellPolicyTradingRulesUnavailableError()
  }
  const constraints = new Map(rules.map((rule) => [
    rule.type,
    rule,
  ]))
  const filters = {}
  for (const type of REQUIRED_FILTERS) {
    filters[type] = readFilterAmount({
      constraints,
      type,
      required: true,
    })
  }
  for (const type of ["MIN_PRICE", "MAX_PRICE", "MAX_QUANTITY", "MAX_NOTIONAL"]) {
    filters[type] = readFilterAmount({
      constraints,
      type,
    })
  }
  return filters
}

function resolveSellFeePolicy({
  pairConfig,
  marketMetadata
}) {
  const {
    makerRate,
    takerRate
  } = pairConfig.fees
  for (const [field, value] of Object.entries({
    makerRate,
    takerRate
  })) {
    assertDecimalString({
      value,
      field
    })
    if (compareDecimal({
      left: value,
      right: "0"
    }) < 0 || compareDecimal({
      left: value,
      right: "1"
    }) >= 0) {
      throw new RangeError(`${field} must be a fractional fee rate from 0 inclusive to 1 exclusive`)
    }
  }
  const postOnly = compareDecimal({
    left: makerRate,
    right: "0"
  }) === 0
  const reservedRole = postOnly || compareDecimal({
    left: makerRate,
    right: takerRate
  }) >= 0 ? "MAKER" : "TAKER"
  const feeRate = reservedRole === "MAKER" ? makerRate : maxDecimal({
    left: makerRate,
    right: takerRate
  })
  const feeAsset = pairConfig.sellFeeAsset ??
    (marketMetadata.market.venue === "binance" ? "QUOTE" : undefined)
  if (feeAsset === "THIRD") {
    throw new Error(
      "Third-asset SELL commission valuation has no approved authoritative quote source; no SELL may be submitted",
    )
  }
  if (!["QUOTE", "BASE"].includes(feeAsset)) {
    throw new Error(
      `Unsupported Legacy Position Reducer SELL commission asset policy for venue ${marketMetadata.market.venue}; configure sellFeeAsset as QUOTE or BASE`,
    )
  }
  return Object.freeze({
    orderType: postOnly ? "LIMIT_MAKER" : "LIMIT",
    reservedRole,
    feeRate,
    feeAsset,
    quoteFeeRate: feeAsset === "QUOTE" ? feeRate : "0",
    baseFeeRate: feeAsset === "BASE" ? feeRate : "0",
  })
}

function findFilterViolation({
  plan,
  filters
}) {
  const notional = multiplyDecimal({
    left: plan.price,
    right: plan.quantity,
  })
  const values = [
    ["MIN_PRICE", plan.price, "below"],
    ["MAX_PRICE", plan.price, "above"],
    ["MIN_QUANTITY", plan.quantity, "below"],
    ["MAX_QUANTITY", plan.quantity, "above"],
    ["MIN_NOTIONAL", notional, "below"],
    ["MAX_NOTIONAL", notional, "above"],
  ]
  for (const [type, actual, direction] of values) {
    const limit = filters[type]
    if (limit === undefined) {
      continue
    }
    const comparison = compareDecimal({
      left: actual,
      right: limit,
    })
    if ((direction === "below" && comparison < 0) ||
        (direction === "above" && comparison > 0)) {
      return type
    }
  }
  const priceIsAligned = compareDecimal({
    left: roundDecimalToIncrement({
      value: plan.price,
      increment: filters.PRICE_INCREMENT,
      direction: "down",
    }),
    right: plan.price,
  }) === 0
  const quantityIsAligned = compareDecimal({
    left: roundDecimalToIncrement({
      value: plan.quantity,
      increment: filters.QUANTITY_INCREMENT,
      direction: "down",
    }),
    right: plan.quantity,
  }) === 0
  if (!priceIsAligned) {
    return "PRICE_INCREMENT"
  }
  if (!quantityIsAligned) {
    return "QUANTITY_INCREMENT"
  }
  return undefined
}

function getFailureExplanation({
  error,
  operation
}) {
  return error instanceof Error && error.message
    ? `REASON: Legacy Position Reducer ${operation} failed: ${error.message}`
    : `REASON: Legacy Position Reducer ${operation} failed with an unsupported condition`
}

function createHumanReadableReason(explanation) {
  const value = typeof explanation === "string" ? explanation.trim() : ""
  if (!value) {
    throw new LegacyPositionReducerTransitionError({ message: "LPR decision requires a human-readable REASON explanation",
code: LEGACY_POSITION_REDUCER_TRANSITION_ERROR_CODES.SELL_DECISION_EXPLANATION_MISSING,
stage: "LPR_SELL_POLICY_EVALUATION",
operation: "createHumanReadableReason" })
  }
  return value.startsWith("REASON: ") ? value : `REASON: ${value}`
}

function createStoppedResult({
  stopState,
  explanation
}) {
  const stopDecision = createLegacyPositionReducerStopDecision({
    explanation: createHumanReadableReason(explanation),
  })
  const nextStopState = latchLegacyPositionReducerStop({
    state: stopState,
    decision: stopDecision,
  })
  return Object.freeze({
    stopState: nextStopState,
    decision: nextStopState.decision,
  })
}

function validateSellPolicyPairConfig(pairConfig) {
  if (!pairConfig || typeof pairConfig !== "object" || Array.isArray(pairConfig)) {
    throw new TypeError("Legacy Position Reducer SELL policy requires pairConfig")
  }
  if (typeof pairConfig.minProfit !== "number" || !Number.isFinite(pairConfig.minProfit)) {
    throw new TypeError("pairConfig.minProfit must be a finite number")
  }
  if (!pairConfig.fees || typeof pairConfig.fees !== "object" || Array.isArray(pairConfig.fees)) {
    throw new TypeError("pairConfig.fees must contain makerRate and takerRate")
  }
  for (const field of ["makerRate", "takerRate"]) {
    if (typeof pairConfig.fees[field] !== "string") {
      throw new TypeError(`pairConfig.fees.${field} must be an exact decimal string`)
    }
  }
}

function validateSellPolicyMarketMetadata(marketMetadata) {
  if (!Array.isArray(marketMetadata?.tradingRules?.constraints)) {
    throw new LegacyPositionReducerSellPolicyTradingRulesUnavailableError()
  }
  if (!marketMetadata?.market ||
      !Array.isArray(marketMetadata.supportedOrderTypes) ||
      marketMetadata.tradingRules.market?.id !== marketMetadata.market.id) {
    throw new TypeError("Legacy Position Reducer SELL policy requires matching market metadata and TradingRules")
  }
}

function validateSellPolicyContext({
  pairConfig,
  marketMetadata,
  cycleState,
}) {
  validateSellPolicyPairConfig(pairConfig)
  validateSellPolicyMarketMetadata(marketMetadata)
  assertLegacyPositionReducerCycleState({
    state: cycleState,
  })
}

function createSellPlan({
  planInput,
  filters,
  feePolicy,
  minProfit
}) {
  const plan = calculateLegacyPositionReducerSellPlan({
    ...planInput,
    minProfit,
    quoteFeeRate: feePolicy.quoteFeeRate,
    baseFeeRate: feePolicy.baseFeeRate,
    priceTickSize: filters.PRICE_INCREMENT,
    quantityStepSize: filters.QUANTITY_INCREMENT,
  })
  return Object.freeze({
    plan,
    filterViolation: findFilterViolation({
      plan,
      filters,
    }),
  })
}

function createContextFailure({
  stopState,
  error,
  operation,
  marketMetadata
} = {}) {
  const stopped = createStoppedResult({
    stopState,
    explanation: getFailureExplanation({
      error,
      operation,
    }),
  })
  return Object.freeze({
    ...stopped,
    failure: new LegacyPositionReducerSellPolicyEvaluationError({
      symbol: marketMetadata?.market?.symbol,
      cause: error,
    }),
  })
}

function createCycleNotReadyResult({ stopState }) {
  return createStoppedResult({
    stopState,
    explanation: "Legacy Position Reducer cannot submit a second SELL or trade from a non-accumulating cycle",
  })
}

function resolveSellPolicyFeeContext({
  pairConfig,
  marketMetadata,
  stopState,
}) {
  let feePolicy
  try {
    feePolicy = resolveSellFeePolicy({
      pairConfig,
      marketMetadata,
    })
  } catch (error) {
    return createContextFailure({
      stopState,
      error,
      operation: "fee policy validation",
      marketMetadata,
    })
  }
  if (!marketMetadata.supportedOrderTypes.includes(feePolicy.orderType)) {
    return createStoppedResult({
      stopState,
      explanation: `Exchange does not support required Legacy Position Reducer ${feePolicy.orderType} SELL orders`,
    })
  }
  return Object.freeze({
    feePolicy,
  })
}

function resolveSellPolicyFilterContext({
  pairConfig,
  marketMetadata,
  stopState,
  feePolicy,
}) {
  try {
    return Object.freeze({
      stopState,
      feePolicy,
      minProfit: String(pairConfig.minProfit),
      filters: resolveExchangeFilters({
        marketMetadata,
      }),
    })
  } catch (error) {
    return createContextFailure({
      stopState,
      error,
      operation: "exchange-filter validation",
      marketMetadata,
    })
  }
}

function resolveSellPolicyContext({
  pairConfig,
  marketMetadata,
  cycleState,
  stopState,
}) {
  try {
    validateSellPolicyContext({
      pairConfig,
      marketMetadata,
      cycleState,
    })
  } catch (error) {
    return createContextFailure({
      stopState,
      error,
      operation: "policy context validation",
      marketMetadata,
    })
  }
  if (cycleState.status !== "ACCUMULATING") {
    return createCycleNotReadyResult({
      stopState,
    })
  }
  const feeContext = resolveSellPolicyFeeContext({
    pairConfig,
    marketMetadata,
    stopState,
  })
  if (feeContext.decision) {
    return feeContext
  }
  return resolveSellPolicyFilterContext({
    pairConfig,
    marketMetadata,
    stopState,
    feePolicy: feeContext.feePolicy,
  })
}

function createSellPlanResult({
  stopState,
  planInput,
  filters,
  feePolicy,
  minProfit,
  marketMetadata,
}) {
  let plan
  let filterViolation
  try {
    ({
      plan,
      filterViolation
    } = createSellPlan({
      planInput,
      filters,
      feePolicy,
      minProfit,
    }))
  } catch (error) {
    return createContextFailure({
      stopState,
      error,
      operation: "SELL planning",
      marketMetadata,
    })
  }
  if (filterViolation) {
    return createStoppedResult({
      stopState,
      explanation: `Legacy Position Reducer SELL violates exchange ${filterViolation}; no quantity or price adjustment is permitted`,
    })
  }
  return Object.freeze({
    stopState,
    plan,
    feePolicy,
  })
}

function createSellOrderIntent({
  plan,
  feePolicy
}) {
  return Object.freeze({
    side: "SELL",
    type: feePolicy.orderType,
    price: plan.price,
    quantity: plan.quantity,
    quoteFeeRate: feePolicy.quoteFeeRate,
    baseFeeRate: feePolicy.baseFeeRate,
    feeAsset: feePolicy.feeAsset,
    reservedRole: feePolicy.reservedRole,
    plan,
  })
}

/**
 * Evaluate one pre-submission LPR mixed SELL using the owner-approved
 * Conservative order-type/fee policy and fail-closed exchange-filter behavior.
 * This pure policy never submits, retries, adjusts or splits an exchange order.
 *
 * @param {object} input
 * @param {object} input.pairConfig Existing per-pair fees.makerRate/fees.takerRate and optional sellFeeAsset (QUOTE or BASE). Third-asset commission valuation is blocked until an authoritative quote source is approved.
 * Binance Spot defaults to QUOTE for SELL commissions; other venues require an explicit policy.
 * @param {object} input.marketMetadata Canonical Market, TradingRules and supported order types.
 * @param {object} input.cycleState Current LPR cycle state.
 * @param {object} input.stopState Global sticky LPR STOP state.
 * @param {object} input.planInput Explicit mixed-SELL accounting and fee-valuation inputs.
 * @returns {object} Immutable STOP-gated decision and, only when eligible, one SELL intent.
 */
export function evaluateLegacyPositionReducerSellDecision({
  pairConfig,
  marketMetadata,
  cycleState,
  stopState,
  planInput,
} = {}) {
  assertLegacyPositionReducerStopState({
    state: stopState,
  })
  const context = resolveSellPolicyContext({
    pairConfig,
    marketMetadata,
    cycleState,
    stopState,
  })
  if (context.decision) {
    return context
  }
  const result = createSellPlanResult({
    stopState,
    planInput,
    filters: context.filters,
    feePolicy: context.feePolicy,
    minProfit: context.minProfit,
    marketMetadata,
  })
  if (result.decision) {
    return result
  }
  const decision = createLegacyPositionReducerLifecycleDecision({
    outcome: "SUBMIT",
    reasonCode: "RECOVERY_SELL_PROFITABILITY_AND_FILTERS_PASSED",
    explanation: createHumanReadableReason("The single mixed SELL passes all profitability and supported exchange-filter requirements"),
  })
  return Object.freeze({
    stopState,
    decision,
    orderIntent: createSellOrderIntent({
      plan: result.plan,
      feePolicy: result.feePolicy,
    }),
  })
}
