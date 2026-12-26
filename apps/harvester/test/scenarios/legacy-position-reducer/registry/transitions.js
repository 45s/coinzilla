// Historical RS_* values are stable HSR identifiers, not strategy identities.
const historicalTransitionIds = [
  "RS_ACCUMULATING_TO_SELL_SUBMITTED",
  "RS_SELL_SUBMITTED_TO_ACCUMULATING_ON_DEFINITE_REJECTION",
  "RS_SELL_SUBMITTED_TO_RECONCILIATION_REQUIRED",
  "RS_SELL_SUBMITTED_TO_UNRESOLVED",
  "RS_RECONCILIATION_REQUIRED_TO_UNRESOLVED",
  "RS_RECONCILED_FILLED_TO_CLOSED",
  "RS_CLOSED_TO_NEXT_ACCUMULATING_CYCLE",
]

export const LPR_TRANSITION_IDS = Object.freeze([
  ...historicalTransitionIds,
  ...historicalTransitionIds.map((id) => id.replace(/^RS_/, "LPR_")),
])
