import { requireString } from "./validation-primitives.js"
import { requireDecisionExplanation, requireReasonCode, mapRecoveryInventoryDisposition, mapRecoveryFilterSnapshot, mapRecoveryPlannedSell, mapStrategyRecoveryEvidenceQuantities } from "./strategy-decision-primitives.js"


export function mapStrategyRecoveryEvidence({ value } = {}) {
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
