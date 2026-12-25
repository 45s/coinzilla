// Historical RS_* values are stable HSR identifiers, not strategy identities.
const historicalCycleStateIds = [
  "ACCUMULATING",
  "SELL_SUBMITTED",
  "RECONCILIATION_REQUIRED",
  "UNRESOLVED",
  "CLOSED",
]

export const LPR_CYCLE_STATE_IDS = Object.freeze([
  ...historicalCycleStateIds,
  ...historicalCycleStateIds.map((id) => id.replace(/^RS_/, "LPR_")),
])
