import { assertDecimalString } from "@coinzilla/utils"
import { BEARER_TOKEN, URL_CREDENTIALS, isNonNegativeSafeInteger, requireString, mapArrayWithIndex, mapData, requireDecimalString, mapOptionalEvidenceTimestamp, mapOptionalEvidenceVersion } from "./validation-primitives.js"

const DECISION_SECRET_ASSIGNMENT = /\b(api[\s_-]?key|api[\s_-]?secret|client[\s_-]?secret|access[\s_-]?token|secret|token|password|signature|cookie|credential|bearer)\b(\s*[:=]\s*|\s+is\s+)(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi

const DECISION_AUTHORIZATION_ASSIGNMENT = /\bauthorization\b\s*[:=]\s*(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi


const requireDecisionExplanation = ({ value, field }) => {
  const explanation = requireString({
    value,
    field,
  })
  return explanation
    .replace(/[\r\n]+/g, " ")
    .replace(DECISION_SECRET_ASSIGNMENT, "$1$2[REDACTED]")
    .replace(DECISION_AUTHORIZATION_ASSIGNMENT, "$1[REDACTED]")
    .replace(BEARER_TOKEN, "Bearer [REDACTED]")
    .replace(URL_CREDENTIALS, "$1[REDACTED]@")
    .slice(0, 512)
}


const requireReasonCode = ({ value, field }) => {
  const code = requireString({
    value,
    field,
  })
  if (!/^[A-Z0-9_]{1,80}$/.test(code)) {
    throw new TypeError(`${field} must be a stable uppercase reason code`)
  }
  return code
}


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


/** Map a strategy decision; no-action recovery decisions require explicit evidence. */
function mapOptionalRecoveryDecimal({ value, field } = {}) {
  if (value === undefined) {
    return undefined
  }
  return requireDecimalString({
    value,
    field,
  })
}


function mapRecoveryInventoryDispositionDecimals({ value } = {}) {
  const decimalFields = [
    ["quantity", "recoveryEvidence.inventoryDisposition.quantity"],
    ["minimumQuantity", "recoveryEvidence.inventoryDisposition.minimumQuantity"],
    ["minimumNotional", "recoveryEvidence.inventoryDisposition.minimumNotional"],
    ["quantityStepSize", "recoveryEvidence.inventoryDisposition.quantityStepSize"],
    ["maximumQuantity", "recoveryEvidence.inventoryDisposition.maximumQuantity"],
    ["maximumNotional", "recoveryEvidence.inventoryDisposition.maximumNotional"],
    ["evaluatedQuantity", "recoveryEvidence.inventoryDisposition.evaluatedQuantity"],
    ["evaluatedNotional", "recoveryEvidence.inventoryDisposition.evaluatedNotional"],
    ["evaluatedPrice", "recoveryEvidence.inventoryDisposition.evaluatedPrice"],
    ["requiredPrice", "recoveryEvidence.inventoryDisposition.requiredPrice"],
    ["maximumPrice", "recoveryEvidence.inventoryDisposition.maximumPrice"],
  ]
  const mapped = {}
  for (const [key, field] of decimalFields) {
    const decimal = mapOptionalRecoveryDecimal({
      value: value[key],
      field,
    })
    if (decimal !== undefined) {
      mapped[key] = decimal
    }
  }
  return mapped
}


function mapRecoveryInventoryDisposition({ value } = {}) {
  if (value === undefined || value === null) {
    return null
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError("recoveryEvidence.inventoryDisposition must be an object or null")
  }
  const allowedFields = new Set([
    "status",
    "reason",
    "quantity",
    "minimumQuantity",
    "minimumNotional",
    "quantityStepSize",
    "maximumQuantity",
    "maximumNotional",
    "evaluatedQuantity",
    "evaluatedNotional",
    "evaluatedPrice",
    "requiredPrice",
    "maximumPrice",
  ])
  if (Object.keys(value).some((key) => !allowedFields.has(key))) {
    throw new TypeError("recoveryEvidence.inventoryDisposition contains unsupported fields")
  }
  const mapped = {
    status: requireString({
      value: value.status,
      field: "recoveryEvidence.inventoryDisposition.status",
    }),
  }
  if (value.reason !== undefined) {
    mapped.reason = requireString({
      value: value.reason,
      field: "recoveryEvidence.inventoryDisposition.reason",
    })
  }
  return {
    ...mapped,
    ...mapRecoveryInventoryDispositionDecimals({ value }),
  }
}


function mapRecoveryFilterConstraint({ value } = {}) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError("recoveryEvidence.filterSnapshot.constraints entries must be objects")
  }
  return {
    type: requireString({
      value: value.type,
      field: "recoveryEvidence.filterSnapshot.constraints.type",
    }),
    status: requireString({
      value: value.status,
      field: "recoveryEvidence.filterSnapshot.constraints.status",
    }),
    value: value.value === null
      ? null
      : requireDecimalString({
        value: value.value,
        field: "recoveryEvidence.filterSnapshot.constraints.value",
      }),
    assetCode: value.assetCode === null
      ? null
      : requireString({
        value: value.assetCode,
        field: "recoveryEvidence.filterSnapshot.constraints.assetCode",
      }),
  }
}


function mapRecoveryFilterSnapshot({ value } = {}) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError("recoveryEvidence.filterSnapshot must be an object")
  }
  if (!Array.isArray(value.constraints) || typeof value.available !== "boolean") {
    throw new TypeError("recoveryEvidence.filterSnapshot must include constraints and availability")
  }
  return {
    capturedAt: mapOptionalEvidenceTimestamp({
      value: value.capturedAt,
      field: "recoveryEvidence.filterSnapshot.capturedAt",
    }),
    version: mapOptionalEvidenceVersion({
      value: value.version,
      field: "recoveryEvidence.filterSnapshot.version",
    }),
    evaluationTimestamp: mapOptionalEvidenceTimestamp({
      value: value.evaluationTimestamp,
      field: "recoveryEvidence.filterSnapshot.evaluationTimestamp",
    }),
    captureSource: requireString({
      value: value.captureSource,
      field: "recoveryEvidence.filterSnapshot.captureSource",
    }),
    available: value.available,
    constraints: mapArrayWithIndex({
      values: value.constraints,
      mapper: ({ value: constraint }) => mapRecoveryFilterConstraint({
        value: constraint,
      }),
    }),
  }
}


function mapRecoveryPlannedSell({ value } = {}) {
  if (value === undefined || value === null) {
    return null
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError("recoveryEvidence.plannedSell must be an object or null")
  }
  if (value.side !== "SELL") {
    throw new TypeError("recoveryEvidence.plannedSell.side must be SELL")
  }
  return {
    side: "SELL",
    type: requireString({
      value: value.type,
      field: "recoveryEvidence.plannedSell.type",
    }),
    price: requireDecimalString({
      value: value.price,
      field: "recoveryEvidence.plannedSell.price",
    }),
    quantity: requireDecimalString({
      value: value.quantity,
      field: "recoveryEvidence.plannedSell.quantity",
    }),
    notional: requireDecimalString({
      value: value.notional,
      field: "recoveryEvidence.plannedSell.notional",
    }),
    reasonCode: requireReasonCode({
      value: value.reasonCode,
      field: "recoveryEvidence.plannedSell.reasonCode",
    }),
    reason: requireDecisionExplanation({
      value: value.reason,
      field: "recoveryEvidence.plannedSell.reason",
    }),
  }
}


function mapStrategyRecoveryEvidenceQuantities({ value } = {}) {
  return {
    activeQuantity: requireDecimalString({
      value: value.activeQuantity,
      field: "recoveryEvidence.activeQuantity",
    }),
    keepQuantity: requireDecimalString({
      value: value.keepQuantity,
      field: "recoveryEvidence.keepQuantity",
    }),
    residualQuantity: requireDecimalString({
      value: value.residualQuantity,
      field: "recoveryEvidence.residualQuantity",
    }),
    candidateQuantity: requireDecimalString({
      value: value.candidateQuantity,
      field: "recoveryEvidence.candidateQuantity",
    }),
    sellableQuantity: requireDecimalString({
      value: value.sellableQuantity,
      field: "recoveryEvidence.sellableQuantity",
    }),
    evaluatedPrice: requireDecimalString({
      value: value.evaluatedPrice,
      field: "recoveryEvidence.evaluatedPrice",
    }),
    residualNotional: requireDecimalString({
      value: value.residualNotional,
      field: "recoveryEvidence.residualNotional",
    }),
    candidateNotional: requireDecimalString({
      value: value.candidateNotional,
      field: "recoveryEvidence.candidateNotional",
    }),
    sellableNotional: requireDecimalString({
      value: value.sellableNotional,
      field: "recoveryEvidence.sellableNotional",
    }),
  }
}


function mapStrategyRecoveryEvidence({ value } = {}) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError("recoveryEvidence must be an object")
  }
  const inventoryDisposition = mapRecoveryInventoryDisposition({
    value: value.inventoryDisposition,
  })
  const plannedSell = mapRecoveryPlannedSell({
    value: value.plannedSell,
  })
  return {
    status: requireString({
      value: value.status,
      field: "recoveryEvidence.status",
    }),
    reasonCode: requireReasonCode({
      value: value.reasonCode,
      field: "recoveryEvidence.reasonCode",
    }),
    reason: requireDecisionExplanation({
      value: value.reason,
      field: "recoveryEvidence.reason",
    }),
    ...(value.explanation === undefined ? {} : {
      explanation: requireDecisionExplanation({
        value: value.explanation,
        field: "recoveryEvidence.explanation",
      }),
    }),
    ...mapStrategyRecoveryEvidenceQuantities({ value }),
    filterSnapshot: mapRecoveryFilterSnapshot({
      value: value.filterSnapshot,
    }),
    ...(inventoryDisposition === null ? {} : { inventoryDisposition }),
    ...(plannedSell === null ? {} : { plannedSell }),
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
