import { assertDecimalString } from "@coinzilla/utils"
import { requireString, mapData, isNonNegativeSafeInteger, mapArrayWithIndex, requireDecimalString } from "./validation-primitives.js"
import { requireDecisionExplanation, requireReasonCode } from "./strategy-decision-primitives.js"
import { mapStrategyRecoveryEvidence } from "./strategy-recovery-evidence.js"


const STRATEGY_DECIMAL_INPUT_FIELDS = Object.freeze([
  "lastBuyPrice",
  "activeBaseQuantity",
  "activeBaseBalance",
  "freeQuoteBalance",
  "freeBaseBalance",
  "quoteCashFlow",
  "committedQuote",
  "committedQuoteBalance",
  "committedBase",
  "committedBaseBalance",
  "outstandingRecoveryAmount",
  "investmentLimit",
  "orderQuantity",
  "keepQuantity",
  "priceStepPercent",
  "makerPercent",
  "takerPercent",
  "minProfit",
])


function mapStrategyDecimalInputs({ inputs }) {
  const mapped = {}
  for (const field of STRATEGY_DECIMAL_INPUT_FIELDS) {
    const value = inputs[field]
    if (value === undefined) {
      continue
    }
    if (field === "lastBuyPrice" && value === null) {
      mapped[field] = null
      continue
    }
    if (typeof value === "number" && (!Number.isFinite(value) || Object.is(value, -0))) {
      continue
    }
    const decimal = typeof value === "number" ? String(value) : value
    if (typeof decimal !== "string") {
      continue
    }
    try {
      assertDecimalString({
        value: decimal,
        field: `inputs.${field}`,
      })
      mapped[field] = decimal
    } catch {
      // Preserve valid decision inputs without letting malformed optional diagnostics hide the decision.
    }
  }
  return mapped
}


function mapStrategyCountInputs({ inputs }) {
  const mapped = {}
  for (const field of ["activeOrderCount", "activeBuyCount", "activeSellCount"]) {
    const value = inputs[field]
    if (isNonNegativeSafeInteger(value)) {
      mapped[field] = value
    }
  }
  return mapped
}


const mapStrategyDecisionInputs = (inputs) => {
  if (!inputs || typeof inputs !== "object" || Array.isArray(inputs)) {
    throw new TypeError("inputs must be an object")
  }
  return {
    ...mapStrategyDecimalInputs({ inputs }),
    ...mapStrategyCountInputs({ inputs }),
  }
}


function resolveStrategyDecisionActionSide({ action, index } = {}) {
  if (action?.side === "BUY" || action?.side === "SELL") {
    return action.side
  }
  throw new TypeError(`actions[${index}].side must be BUY or SELL`)
}


function mapStrategyDecisionActionReason({ action, index } = {}) {
  const reasonFields = {}
  if (action?.reason !== undefined) {
    reasonFields.reason = requireReasonCode({
      value: action.reason,
      field: `actions[${index}].reason`,
    })
  }
  if (action?.reasonCode !== undefined) {
    reasonFields.reasonCode = requireReasonCode({
      value: action.reasonCode,
      field: `actions[${index}].reasonCode`,
    })
  }
  if (action?.explanation !== undefined) {
    reasonFields.explanation = requireDecisionExplanation({
      value: action.explanation,
      field: `actions[${index}].explanation`,
    })
  }
  return reasonFields
}


function mapStrategyDecisionAction({ value: action, index } = {}) {
  return {
    side: resolveStrategyDecisionActionSide({
      action,
      index,
    }),
    type: requireString({
      value: action?.type,
      field: `actions[${index}].type`,
    }),
    price: requireDecimalString({
      value: action?.price,
      field: `actions[${index}].price`,
    }),
    quantity: requireDecimalString({
      value: action?.quantity,
      field: `actions[${index}].quantity`,
    }),
    ...mapStrategyDecisionActionReason({
      action,
      index,
    }),
  }
}


function mapStrategyDecisionReasonFields({ reason, reasonCode, explanation } = {}) {
  const fields = {}
  if (typeof reason === "string" && reason.trim()) {
    fields.reason = requireDecisionExplanation({
      value: reason,
      field: "reason",
    }).slice(0, 160)
  }
  if (typeof reasonCode === "string" && reasonCode.trim()) {
    fields.reasonCode = requireReasonCode({
      value: reasonCode,
      field: "reasonCode",
    })
  }
  if (explanation !== undefined) {
    fields.explanation = requireDecisionExplanation({
      value: explanation,
      field: "explanation",
    })
  }
  return fields
}


function assertStrategyDecisionShape({ strategy, actions, recoveryEvidence } = {}) {
  if (strategy !== "CONSERVATIVE") {
    throw new TypeError("strategy must be CONSERVATIVE")
  }
  if (!Array.isArray(actions) || (actions.length === 0 && recoveryEvidence === undefined)) {
    throw new TypeError("strategy decision must contain actions or recovery evidence")
  }
}


function mapStrategyDecisionPayload({
  strategy,
  symbol,
  referencePrice,
  reason,
  reasonCode,
  explanation,
  inputs,
  actions,
  recoveryEvidence,
} = {}) {
  assertStrategyDecisionShape({
    strategy,
    actions,
    recoveryEvidence,
  })
  return {
    strategy,
    symbol: requireString({
      value: symbol,
      field: "symbol",
    }),
    referencePrice: requireDecimalString({
      value: referencePrice,
      field: "referencePrice",
    }),
    ...mapStrategyDecisionReasonFields({
      reason,
      reasonCode,
      explanation,
    }),
    ...(inputs === undefined ? {} : { inputs: mapStrategyDecisionInputs(inputs) }),
    ...(recoveryEvidence === undefined ? {} : {
      recoveryEvidence: mapStrategyRecoveryEvidence({ value: recoveryEvidence }),
    }),
    actions: mapArrayWithIndex({
      values: actions,
      mapper: mapStrategyDecisionAction,
    }),
  }
}


export const mapStrategyDecisionData = (input = {}) =>
  mapData({
    input,
    operation: "Strategy-decision event mapping",
    mapper: mapStrategyDecisionPayload,
  })
