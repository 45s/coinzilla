import { addDecimal, compareDecimal } from "@coinzilla/utils"
import { requireString, mapData, requireDecimalString } from "./validation-primitives.js"


/** Map a completed recovery cycle with its profit threshold and exact retained-inventory evidence. */
export const mapRecoveryCycleCompletedData = (input = {}) =>
  mapData({
    input,
    operation: "Recovery-cycle-completed event mapping",
    mapper: ({ strategyId, symbol, marketId, freeQuantity, keepQuantity, minProfit, realizedNetProfit, dust }) => {
      const mappedKeepQuantity = requireDecimalString({ value: keepQuantity,
        field: "keepQuantity" })
      const mappedMinProfit = requireDecimalString({ value: minProfit,
        field: "minProfit" })
      const mappedFreeQuantity = requireDecimalString({ value: freeQuantity,
        field: "freeQuantity" })
      const mappedRealizedNetProfit = requireDecimalString({ value: realizedNetProfit,
        field: "realizedNetProfit" })
      if (compareDecimal({ left: mappedKeepQuantity,
        right: "0" }) < 0) {throw new RangeError("keepQuantity must be non-negative")}
      if (compareDecimal({ left: mappedMinProfit,
        right: "0.01" }) < 0) {throw new RangeError("minProfit must be at least 0.01")}
      if (compareDecimal({ left: mappedRealizedNetProfit,
        right: mappedMinProfit }) < 0) {throw new RangeError("realizedNetProfit must meet minProfit")}
      const mappedDust = dust === undefined ? undefined : mapRecoveryDustData({ dust })
      const expectedFreeQuantity = addDecimal({ left: mappedKeepQuantity,
        right: mappedDust?.quantity ?? "0" })
      if (compareDecimal({ left: mappedFreeQuantity,
        right: expectedFreeQuantity }) !== 0) {
        throw new RangeError("freeQuantity must equal keepQuantity plus validated exchange-constrained dust")
      }
      return {
        symbol: requireString({ value: symbol,
          field: "symbol" }),
        marketId: requireString({ value: marketId,
          field: "marketId" }),
        ...(strategyId === undefined ? {} : {
          strategyId: requireString({
            value: strategyId,
            field: "strategyId",
          }),
        }),
        freeQuantity: mappedFreeQuantity,
        keepQuantity: mappedKeepQuantity,
        minProfit: mappedMinProfit,
        realizedNetProfit: mappedRealizedNetProfit,
        ...(mappedDust === undefined ? {} : { dust: mappedDust }),
      }
    },
  })


/** Map an explicit non-completion evaluation for a fully filled recovery SELL. */
export const mapRecoveryCycleNotCompletedData = (input = {}) =>
  mapData({
    input,
    operation: "Recovery-cycle-not-completed event mapping",
    mapper: (fields) => mapRecoveryCycleNotCompletedFields(fields),
  })


function mapRecoveryCycleNotCompletedFields({
  symbol,
  marketId,
  sellOrderClientId,
  sellOrderBrokerOrderId,
  outcome,
  reason,
  realizedNetProfit,
  activeQuantity,
  keepQuantity,
  minProfit,
}) {
  const metrics = {
    reason: requireString({
      value: reason,
      field: "reason",
    }),
    realizedNetProfit: requireDecimalString({
      value: realizedNetProfit,
      field: "realizedNetProfit",
    }),
    activeQuantity: requireDecimalString({
      value: activeQuantity,
      field: "activeQuantity",
    }),
    keepQuantity: requireDecimalString({
      value: keepQuantity,
      field: "keepQuantity",
    }),
    minProfit: requireDecimalString({
      value: minProfit,
      field: "minProfit",
    }),
  }
  validateRecoveryCycleNonCompletion({
    outcome,
    ...metrics,
  })
  return {
    ...mapRecoveryCycleOrderIdentity({
      symbol,
      marketId,
      sellOrderClientId,
      sellOrderBrokerOrderId,
    }),
    outcome,
    ...metrics,
  }
}


function validateRecoveryCycleNonCompletion({
  outcome,
  reason,
  realizedNetProfit,
  activeQuantity,
  keepQuantity,
  minProfit,
}) {
  validateRecoveryCycleNonCompletionReason({
    outcome,
    reason,
  })
  validateRecoveryCycleNonCompletionQuantities({
    outcome,
    reason,
    realizedNetProfit,
    activeQuantity,
    keepQuantity,
    minProfit,
  })
}


function mapRecoveryCycleOrderIdentity({
  symbol,
  marketId,
  sellOrderClientId,
  sellOrderBrokerOrderId,
}) {
  return {
    symbol: requireString({
      value: symbol,
      field: "symbol",
    }),
    marketId: requireString({
      value: marketId,
      field: "marketId",
    }),
    sellOrderClientId: requireString({
      value: sellOrderClientId,
      field: "sellOrderClientId",
    }),
    sellOrderBrokerOrderId: requireString({
      value: sellOrderBrokerOrderId,
      field: "sellOrderBrokerOrderId",
    }),
  }
}




function validateRecoveryCycleNonCompletionReason({
    outcome,
    reason,
  }) {
  const continueReasons = [
    "RESIDUAL_INVENTORY_REQUIRES_SELL_THROUGH",
    "RECOVERY_PROFIT_TARGET_NOT_MET_CONTINUE_RECOVERY",
  ]
  if (!["CONTINUE_SELL_THROUGH", "BLOCKED"].includes(outcome)) {
    throw new TypeError("outcome must be CONTINUE_SELL_THROUGH or BLOCKED")
  }
  if (outcome === "CONTINUE_SELL_THROUGH" && !continueReasons.includes(reason)) {
    throw new TypeError("CONTINUE_SELL_THROUGH requires a recognized residual sell-through reason")
  }
  if (outcome === "BLOCKED" && continueReasons.includes(reason)) {
    throw new TypeError("BLOCKED cannot use a residual sell-through reason")
  }
}


function validateRecoveryCycleNonCompletionQuantities({
  outcome,
  reason,
  realizedNetProfit,
  activeQuantity,
  keepQuantity,
  minProfit,
}) {
  const activeIsNegative = compareDecimal({
    left: activeQuantity,
    right: "0",
  }) < 0
  const keepIsNegative = compareDecimal({
    left: keepQuantity,
    right: "0",
  }) < 0
  if (activeIsNegative || keepIsNegative) {
    throw new RangeError("activeQuantity and keepQuantity must be non-negative")
  }
  if (compareDecimal({
    left: minProfit,
    right: "0.01",
  }) < 0) {
    throw new RangeError("minProfit must be at least 0.01")
  }
  if (outcome === "CONTINUE_SELL_THROUGH" &&
      compareDecimal({
        left: activeQuantity,
        right: keepQuantity,
      }) <= 0) {
    throw new RangeError("CONTINUE_SELL_THROUGH requires active inventory above keepQuantity")
  }
  if (reason === "RECOVERY_PROFIT_TARGET_NOT_MET_CONTINUE_RECOVERY" &&
      compareDecimal({
        left: realizedNetProfit,
        right: minProfit,
      }) >= 0) {
    throw new RangeError("RECOVERY_PROFIT_TARGET_NOT_MET_CONTINUE_RECOVERY requires realized profit below minProfit")
  }
  if (reason === "RESIDUAL_INVENTORY_REQUIRES_SELL_THROUGH" &&
      compareDecimal({
        left: realizedNetProfit,
        right: minProfit,
      }) < 0) {
    throw new RangeError("RESIDUAL_INVENTORY_REQUIRES_SELL_THROUGH requires realized profit to meet minProfit")
  }
  if (outcome === "BLOCKED" && reason === "RECOVERY_SELL_FAILED_MIN_PROFIT" &&
      compareDecimal({
        left: realizedNetProfit,
        right: minProfit,
      }) >= 0) {
    throw new RangeError("RECOVERY_SELL_FAILED_MIN_PROFIT requires realized profit below minProfit")
  }
}


const mapRecoveryDustData = ({ dust }) => {
  if (dust === undefined) {
    return undefined
  }
  if (!dust || typeof dust !== "object" || Array.isArray(dust) ||
      dust.status !== "EXCHANGE_CONSTRAINED_DUST") {
    throw new TypeError("dust.status must be EXCHANGE_CONSTRAINED_DUST")
  }
  if (!Object.hasOwn(recoveryDustFieldsByReason, dust.reason)) {
    throw new TypeError("dust.reason must identify the limiting exchange filter")
  }
  const fields = recoveryDustFieldsByReason[dust.reason]
  const mapped = mapRequiredRecoveryDustEvidence({
    dust,
    fields,
  })
  validateRecoveryDustPositiveValues({ mapped })
  validateRecoveryDustEvaluatedQuantity({ mapped })
  validateRecoveryDustReasonEvidence({
    dust,
    mapped,
  })
  return mapOptionalRecoveryDustEvidence({
    dust,
    mapped,
  })
}


/** Preserve decision-time evaluated values; never reconstruct them from newer market data. */
const mapOptionalRecoveryDustEvidence = ({ dust, mapped }) => {
  for (const field of ["evaluatedPrice", "evaluatedNotional"]) {
    if (dust[field] === undefined) {
      continue
    }
    const value = requireDecimalString({
      value: dust[field],
      field: `dust.${field}`,
    })
    if (field === "evaluatedPrice" && compareDecimal({
      left: value,
      right: "0",
    }) <= 0) {
      throw new RangeError("dust.evaluatedPrice must be positive")
    }
    if (field === "evaluatedNotional" && compareDecimal({
      left: value,
      right: "0",
    }) < 0) {
      throw new RangeError("dust.evaluatedNotional must be non-negative")
    }
    mapped[field] = value
  }
  return mapped
}


const recoveryDustFieldsByReason = {
  MIN_QUANTITY: ["minimumQuantity", "evaluatedQuantity"],
  MIN_NOTIONAL: ["minimumQuantity", "minimumNotional", "evaluatedQuantity", "evaluatedNotional"],
  QUANTITY_INCREMENT: ["quantityStepSize", "evaluatedQuantity"],
}


const validateRecoveryDustPositiveValues = ({ mapped }) => {
  if (compareDecimal({
    left: mapped.quantity,
    right: "0",
  }) <= 0) {
    throw new RangeError("dust.quantity must be positive")
  }
  for (const field of ["minimumQuantity", "minimumNotional", "quantityStepSize"]) {
    if (mapped[field] !== undefined && compareDecimal({
      left: mapped[field],
      right: "0",
    }) <= 0) {
      throw new RangeError(`dust.${field} must be positive`)
    }
  }
}


const validateRecoveryDustEvaluatedQuantity = ({ mapped }) => {
  if (mapped.evaluatedQuantity !== undefined && compareDecimal({
    left: mapped.evaluatedQuantity,
    right: "0",
  }) < 0) {
    throw new RangeError("dust.evaluatedQuantity must be non-negative")
  }
}


const validateRecoveryDustReasonEvidence = ({ dust, mapped }) => {
  if (dust.reason === "MIN_QUANTITY") {
    validateMinimumQuantityDustEvidence({ mapped })
    return
  }
  if (dust.reason === "MIN_NOTIONAL") {
    validateMinimumNotionalDustEvidence({ mapped })
    return
  }
  validateQuantityIncrementDustEvidence({ mapped })
}


const mapRequiredRecoveryDustEvidence = ({ dust, fields }) => {
  const mapped = {
    status: "EXCHANGE_CONSTRAINED_DUST",
    quantity: requireDecimalString({
      value: dust.quantity,
      field: "dust.quantity",
    }),
    reason: dust.reason,
  }
  for (const field of fields) {
    mapped[field] = requireDecimalString({
      value: dust[field],
      field: `dust.${field}`,
    })
  }
  return mapped
}


const validateMinimumQuantityDustEvidence = ({ mapped }) => {
  if (compareDecimal({
    left: mapped.evaluatedQuantity,
    right: mapped.minimumQuantity,
  }) >= 0) {
    throw new RangeError("dust MIN_QUANTITY evidence does not prove the quantity is below the minimum")
  }
}


const validateMinimumNotionalDustEvidence = ({ mapped }) => {
  const quantityBelowMinimum = compareDecimal({
    left: mapped.evaluatedQuantity,
    right: mapped.minimumQuantity,
  }) < 0
  const notionalMeetsMinimum = compareDecimal({
    left: mapped.evaluatedNotional,
    right: mapped.minimumNotional,
  }) >= 0
  const notionalIsNonPositive = compareDecimal({
    left: mapped.evaluatedNotional,
    right: "0",
  }) <= 0
  if (quantityBelowMinimum || notionalIsNonPositive || notionalMeetsMinimum) {
    throw new RangeError("dust MIN_NOTIONAL evidence does not prove the notional is below the minimum")
  }
}


const validateQuantityIncrementDustEvidence = ({ mapped }) => {
  if (compareDecimal({
    left: mapped.evaluatedQuantity,
    right: mapped.quantityStepSize,
  }) >= 0) {
    throw new RangeError("dust QUANTITY_INCREMENT evidence must record a fee-adjusted candidate below the quantity step")
  }
}
