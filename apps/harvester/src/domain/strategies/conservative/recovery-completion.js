import { addDecimal, assertDecimalString, compareDecimal, subtractDecimal } from "@coinzilla/utils"

function validateDustDispositionEvidence({ inventoryDisposition, activeQuantity, keepQuantity }) {
  if (inventoryDisposition === undefined) {
    return undefined
  }
  if (!inventoryDisposition || inventoryDisposition.status !== "EXCHANGE_CONSTRAINED_DUST") {
    return undefined
  }
  const { quantity, reason } = inventoryDisposition
  assertDecimalString({ value: quantity,
field: "inventoryDisposition.quantity" })
  const expectedQuantity = subtractDecimal({ left: activeQuantity,
right: keepQuantity })
  if (compareDecimal({ left: quantity,
right: "0" }) <= 0 ||
      compareDecimal({ left: quantity,
right: expectedQuantity }) !== 0) {
    return undefined
  }

  const positiveFields = ["minimumQuantity", "minimumNotional", "quantityStepSize"]
  const nonNegativeFields = ["evaluatedQuantity", "evaluatedNotional"]
  for (const field of [...positiveFields, ...nonNegativeFields]) {
    const value = inventoryDisposition[field]
    if (value === undefined) {
      continue
    }
    assertDecimalString({ value,
field: `inventoryDisposition.${field}` })
    const comparison = compareDecimal({ left: value,
right: "0" })
    if (positiveFields.includes(field) && comparison <= 0) {
      return undefined
    }
    if (nonNegativeFields.includes(field) && comparison < 0) {
      return undefined
    }
  }
  return { quantity,
reason }
}

function normalizeMinimumQuantityDust({ inventoryDisposition, quantity, reason }) {
  if (inventoryDisposition.minimumQuantity === undefined ||
      inventoryDisposition.evaluatedQuantity === undefined ||
      compareDecimal({ left: inventoryDisposition.evaluatedQuantity,
right: "0" }) < 0 ||
      compareDecimal({
        left: inventoryDisposition.evaluatedQuantity,
        right: inventoryDisposition.minimumQuantity,
      }) >= 0) {
    return undefined
  }
  return Object.freeze({
    status: "EXCHANGE_CONSTRAINED_DUST",
    quantity,
    reason,
    minimumQuantity: inventoryDisposition.minimumQuantity,
    evaluatedQuantity: inventoryDisposition.evaluatedQuantity,
  })
}

function normalizeMinimumNotionalDust({ inventoryDisposition, quantity, reason }) {
  if (inventoryDisposition.minimumQuantity === undefined ||
      inventoryDisposition.minimumNotional === undefined ||
      inventoryDisposition.evaluatedQuantity === undefined ||
      inventoryDisposition.evaluatedNotional === undefined ||
      compareDecimal({ left: inventoryDisposition.evaluatedQuantity,
right: "0" }) <= 0 ||
      compareDecimal({ left: inventoryDisposition.evaluatedNotional,
right: "0" }) <= 0 ||
      compareDecimal({
        left: inventoryDisposition.evaluatedQuantity,
        right: inventoryDisposition.minimumQuantity,
      }) < 0 ||
      compareDecimal({
        left: inventoryDisposition.evaluatedNotional,
        right: inventoryDisposition.minimumNotional,
      }) >= 0) {
    return undefined
  }
  return Object.freeze({
    status: "EXCHANGE_CONSTRAINED_DUST",
    quantity,
    reason,
    minimumQuantity: inventoryDisposition.minimumQuantity,
    minimumNotional: inventoryDisposition.minimumNotional,
    evaluatedQuantity: inventoryDisposition.evaluatedQuantity,
    evaluatedNotional: inventoryDisposition.evaluatedNotional,
  })
}

function normalizeQuantityIncrementDust({ inventoryDisposition, quantity, reason }) {
  if (inventoryDisposition.quantityStepSize === undefined ||
      inventoryDisposition.evaluatedQuantity === undefined ||
      compareDecimal({
        left: inventoryDisposition.evaluatedQuantity,
        right: inventoryDisposition.quantityStepSize,
      }) >= 0 ||
      compareDecimal({
        left: quantity,
        right: addDecimal({
          left: inventoryDisposition.quantityStepSize,
          right: inventoryDisposition.quantityStepSize,
        }),
      }) >= 0) {
    return undefined
  }
  return Object.freeze({
    status: "EXCHANGE_CONSTRAINED_DUST",
    quantity,
    reason,
    quantityStepSize: inventoryDisposition.quantityStepSize,
    evaluatedQuantity: inventoryDisposition.evaluatedQuantity,
  })
}

function normalizeDustDisposition({ inventoryDisposition, activeQuantity, keepQuantity }) {
  const evidence = validateDustDispositionEvidence({
    inventoryDisposition,
    activeQuantity,
    keepQuantity,
  })
  if (!evidence) {
    return undefined
  }
  if (evidence.reason === "MIN_QUANTITY") {
    return normalizeMinimumQuantityDust({ inventoryDisposition,
...evidence })
  }
  if (evidence.reason === "MIN_NOTIONAL") {
    return normalizeMinimumNotionalDust({ inventoryDisposition,
...evidence })
  }
  if (evidence.reason === "QUANTITY_INCREMENT") {
    return normalizeQuantityIncrementDust({ inventoryDisposition,
...evidence })
  }
  return undefined
}

/**
 * Complete only after a reconciled recovery SELL, sufficient net profit, and
 * exact classification of residual dust.
 *
 * @param {object} input
 * @param {boolean} input.sellOrderFullyFilled A terminal FILLED SELL with reconciled execution history.
 * @param {string} input.spent Full accumulated BUY cost including actual fees.
 * @param {string} input.netSellProceeds Cumulative confirmed net SELL proceeds.
 * @param {string} input.activeQuantity Active base quantity after confirmed fills.
 * @param {string} input.keepQuantity Configured pair-level retained quantity.
 * @param {string} input.minProfit Minimum realized net profit.
 * @param {object} [input.inventoryDisposition] Fresh strategy evidence for exchange-constrained dust.
 * @param {string} [input.inventoryDisposition.quantity] Exact active quantity above keepQuantity.
 * @param {"MIN_QUANTITY"|"MIN_NOTIONAL"|"QUANTITY_INCREMENT"} [input.inventoryDisposition.reason] Limiting exchange filter.
 */
function validateRecoveryCompletionInput({
  sellOrderFullyFilled,
  spent,
  netSellProceeds,
  activeQuantity,
  keepQuantity,
  minProfit,
}) {
  if (typeof sellOrderFullyFilled !== "boolean") {
    throw new TypeError("sellOrderFullyFilled must be a boolean")
  }
  for (const [field, value] of Object.entries({
    spent,
    netSellProceeds,
    activeQuantity,
    keepQuantity,
    minProfit,
  })) {
    assertDecimalString({
      value,
      field,
    })
  }
  if (compareDecimal({
    left: spent,
    right: "0",
  }) < 0 ||
      compareDecimal({
        left: netSellProceeds,
        right: "0",
      }) < 0 ||
      compareDecimal({
        left: activeQuantity,
        right: "0",
      }) < 0 ||
      compareDecimal({
        left: keepQuantity,
        right: "0",
      }) < 0 ||
      compareDecimal({
        left: minProfit,
        right: "0.01",
      }) < 0) {
    throw new RangeError("Invalid recovery completion inputs")
  }
}

function createRecoveryCompletionResult({
  realizedNetProfit,
  dust,
}) {
  return ({ eligible, pause, reason, freeQuantity = "0" }) => Object.freeze({
    eligible,
    pause,
    reason,
    freeQuantity,
    realizedNetProfit,
    ...(dust ? { dust } : {}),
  })
}

function resolveResidualInventoryOutcome({
  activeQuantity,
  keepQuantity,
  minProfit,
  realizedNetProfit,
  dust,
  result,
}) {
  if (compareDecimal({
    left: activeQuantity,
    right: keepQuantity,
  }) < 0) {
    return result({
      eligible: false,
      pause: true,
      reason: "INSUFFICIENT_ACTIVE_INVENTORY_FOR_FREE_ALLOCATION",
    })
  }
  // When there is residual inventory above keepQuantity and no dust evidence,
  // the strategy must continue selling through without pausing.
  if (compareDecimal({
    left: activeQuantity,
    right: keepQuantity,
  }) > 0 && !dust) {
    const reason = compareDecimal({
      left: realizedNetProfit,
      right: minProfit,
    }) < 0
      ? "RECOVERY_PROFIT_TARGET_NOT_MET_CONTINUE_RECOVERY"
      : "RESIDUAL_INVENTORY_REQUIRES_SELL_THROUGH"
    return result({
      eligible: false,
      pause: false,
      reason,
    })
  }
  return undefined
}

/**
 * Classify the residual inventory outcome for external callers.
 *
 * Returns an object describing why recovery completion is deferred or
 * why it can proceed. The shape mirrors the internal `result` payload used
 * by `resolveResidualInventoryOutcome`.
 *
 * @param {object} params
 * @param {string} params.activeQuantity
 * @param {string} params.keepQuantity
 * @param {string} params.minProfit
 * @param {string} params.realizedNetProfit
 * @param {object|undefined} params.dust
 * @returns {{eligible: boolean, pause: boolean, reason: string|null}|null}
 */
export function classifyResidualInventoryOutcome({
  activeQuantity,
  keepQuantity,
  minProfit,
  realizedNetProfit,
  dust,
}) {
  // Reuse the internal logic to keep behavior consistent.
  const dummyResult = ({
    eligible,
    pause,
    reason,
  }) => ({ eligible, pause, reason });

  const outcome = resolveResidualInventoryOutcome({
    activeQuantity,
    keepQuantity,
    minProfit,
    realizedNetProfit,
    dust,
    result: dummyResult,
  });

  // If the internal resolver did not produce a residual outcome,
  // return null to indicate no deferral.
  return outcome || null;
}

function resolveRecoveryCompletionOutcome({
  sellOrderFullyFilled,
  activeQuantity,
  keepQuantity,
  minProfit,
  realizedNetProfit,
  dust,
  invalidDust,
  result,
}) {
  if (!sellOrderFullyFilled) {
    return result({
      eligible: false,
      pause: false,
      reason: "RECOVERY_SELL_NOT_FULLY_FILLED",
    })
  }
  if (invalidDust) {
    return result({
      eligible: false,
      pause: true,
      reason: "INVALID_EXCHANGE_CONSTRAINED_DUST_EVIDENCE",
    })
  }
  const residualOutcome = resolveResidualInventoryOutcome({
    activeQuantity,
    keepQuantity,
    minProfit,
    realizedNetProfit,
    dust,
    result,
  })
  if (residualOutcome) {
    return residualOutcome
  }
  if (compareDecimal({
    left: realizedNetProfit,
    right: minProfit,
  }) < 0) {
    return result({
      eligible: false,
      pause: true,
      reason: "RECOVERY_SELL_FAILED_MIN_PROFIT",
    })
  }
  return result({
    eligible: true,
    pause: false,
    reason: null,
    freeQuantity: dust
      ? addDecimal({
        left: keepQuantity,
        right: dust.quantity,
      })
      : keepQuantity,
  })
}
/**
 * Complete only after a reconciled recovery SELL, sufficient net profit, and
 * exact classification of residual dust.
 *
 * @param {object} input
 * @param {boolean} input.sellOrderFullyFilled A terminal FILLED SELL with reconciled execution history.
 * @param {string} input.spent Full accumulated BUY cost including actual fees.
 * @param {string} input.netSellProceeds Cumulative confirmed net SELL proceeds.
 * @param {string} input.activeQuantity Active base quantity after confirmed fills.
 * @param {string} input.keepQuantity Configured pair-level retained quantity.
 * @param {string} input.minProfit Minimum realized net profit.
 * @param {object} [input.inventoryDisposition] Fresh strategy evidence for exchange-constrained dust.
 * @param {string} [input.inventoryDisposition.quantity] Exact active quantity above keepQuantity.
 * @param {"MIN_QUANTITY"|"MIN_NOTIONAL"|"QUANTITY_INCREMENT"} [input.inventoryDisposition.reason] Limiting exchange filter.
 */
export function evaluateRecoveryCompletion(input = {}) {
  validateRecoveryCompletionInput(input)
  const realizedNetProfit = subtractDecimal({
    left: input.netSellProceeds,
    right: input.spent,
  })
  const dust = normalizeDustDisposition({
    inventoryDisposition: input.inventoryDisposition,
    activeQuantity: input.activeQuantity,
    keepQuantity: input.keepQuantity,
  })
  const invalidDust = input.inventoryDisposition?.status === "EXCHANGE_CONSTRAINED_DUST" && !dust
  const result = createRecoveryCompletionResult({
    realizedNetProfit,
    dust,
  })
  return resolveRecoveryCompletionOutcome({
    sellOrderFullyFilled: input.sellOrderFullyFilled,
    activeQuantity: input.activeQuantity,
    keepQuantity: input.keepQuantity,
    minProfit: input.minProfit,
    realizedNetProfit,
    dust,
    invalidDust,
    result,
  })
}
