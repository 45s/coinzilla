import { assertDecimalString, compareDecimal } from "@coinzilla/utils"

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

export function assertPositiveDecimal({ value, field }) {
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
  if (!pairConfig.fees || typeof pairConfig.fees !== "object" || Array.isArray(pairConfig.fees)) {
    throw new TypeError("Legacy Position Reducer BUY policy requires makerRate and takerRate fees")
  }
  for (const field of ["makerRate", "takerRate"]) {
    const value = pairConfig.fees[field]
    assertNonNegativeDecimal({
      value,
      field: `pairConfig.fees.${field}`,
    })
    if (compareDecimal({
      left: value,
      right: "1",
    }) >= 0) {
      throw new RangeError(`pairConfig.fees.${field} must be less than 1`)
    }
  }
  if (pairConfig.investmentLimit !== undefined) {
    assertPositiveDecimal({
      value: pairConfig.investmentLimit,
      field: "pairConfig.investmentLimit",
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

export function validateBuyDecisionInput({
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

