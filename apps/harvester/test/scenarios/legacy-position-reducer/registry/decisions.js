// Historical RS_* values are stable HSR identifiers, not strategy identities.
const historicalDecisionIds = [
  "RS_BUY_ELIGIBILITY",
  "RS_SELL_ELIGIBILITY",
  "RS_SELL_PLAN",
  "RS_ORDER_LIFECYCLE",
  "RS_TERMINAL_RECONCILIATION",
  "RS_STOP_GATE",
  "RS_ACCOUNT_ALLOCATION",
]

export const LPR_DECISION_IDS = Object.freeze([
  ...historicalDecisionIds,
  ...historicalDecisionIds.map((id) => id.replace(/^RS_/, "LPR_")),
])
