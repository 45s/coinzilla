// Historical RS_* values are stable HSR identifiers, not strategy identities.
const historicalInvariantIds = [
  "RS_STABLE_OWNERSHIP",
  "RS_NO_SYNTHETIC_INVENTORY",
  "RS_CUSTODY_CONSERVATION",
  "RS_QUANTITY_CONSERVATION",
  "RS_FINANCIAL_CONSERVATION",
  "RS_RECOVERY_MINIMUM_CANNOT_BE_SUBSIDIZED",
  "RS_NO_CROSS_SUBSIDY", // Deprecated historical scenario metadata; legacy loss is no longer a veto.
  "RS_LEGACY_HISTORICAL_COST_INCLUDED_IN_COMBINED",
  "RS_EXACT_ONCE",
  "RS_CONFLICT_REJECTION",
  "RS_DUAL_PROJECTION_ATOMICITY",
  "RS_ONE_SELL_PER_CYCLE",
  "RS_DEFINITE_REJECTION_RELEASES_ONLY_MATCHING_UNACKNOWLEDGED_RESERVATION",
  "RS_RESERVATION_CONSERVATION",
  "RS_STOP_INVESTMENT_ONLY",
  "RS_RECONCILIATION_CONTINUES",
  "RS_CYCLE_CLOSURE_GUARD",
]

export const LPR_INVARIANT_IDS = Object.freeze([
  ...historicalInvariantIds,
  ...historicalInvariantIds.map((id) => id.replace(/^RS_/, "LPR_")),
])
