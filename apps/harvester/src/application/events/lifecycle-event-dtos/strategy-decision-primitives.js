export const DECISION_SECRET_ASSIGNMENT = /\b(api[\s_-]?key|api[\s_-]?secret|client[\s_-]?secret|access[\s_-]?token|secret|token|password|signature|cookie|credential|bearer)\b(\s*[:=]\s*|\s+is\s+)(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi

export const DECISION_AUTHORIZATION_ASSIGNMENT = /\bauthorization\b\s*[:=]\s*(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi


export const requireDecisionExplanation = ({ value, field }) => {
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


export const requireReasonCode = ({ value, field }) => {
  const code = requireString({
    value,
    field,
  })
  if (!/^[A-Z0-9_]{1,80}$/.test(code)) {
    throw new TypeError(`${field} must be a stable uppercase reason code`)
  }
  return code
}


/** Map a strategy decision; no-action recovery decisions require explicit evidence. */
export function mapOptionalRecoveryDecimal({ value, field } = {}) {
  if (value === undefined) {
    return undefined
  }
  return requireDecimalString({
    value,
    field,
  })
}


export function mapRecoveryInventoryDispositionDecimals({ value } = {}) {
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


export function mapRecoveryInventoryDisposition({ value } = {}) {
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


export function mapRecoveryFilterConstraint({ value } = {}) {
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


export function mapRecoveryFilterSnapshot({ value } = {}) {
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


export function mapRecoveryPlannedSell({ value } = {}) {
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


export function mapStrategyRecoveryEvidenceQuantities({ value } = {}) {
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
