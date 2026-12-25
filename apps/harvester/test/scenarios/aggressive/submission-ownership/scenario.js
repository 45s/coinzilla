export const aggressiveSubmissionOwnershipScenario = Object.freeze({
  id: "GC-AGGRESSIVE-SUBMISSION-OWNERSHIP-001",
  name: "Aggressive grid BUY and SELL ownership remain isolated under the shared strategy submission contract",
  layer: "APPLICATION",
  status: "PARTIAL",
  executionStatus: "EXECUTABLE",
  executable: true,
  inputSchema: Object.freeze({
    type: "object",
    required: Object.freeze([]),
    properties: Object.freeze({}),
    additionalProperties: false,
  }),
  defaultInput: Object.freeze({}),
  input: Object.freeze({}),
  details: Object.freeze({
    given: Object.freeze({
      strategyId: "GC-aggressive",
      gridBuy: "a strategy-owned Aggressive Position",
      gridSell: "the same Position and its originating BUY Fill inventory lot",
    }),
    when: Object.freeze([
      Object.freeze({ type: "VALIDATE_AGGRESSIVE_GRID_BUY_OWNERSHIP" }),
      Object.freeze({ type: "VALIDATE_AGGRESSIVE_GRID_SELL_OWNERSHIP" }),
      Object.freeze({ type: "REJECT_LPR_CYCLE_ID_ON_AGGRESSIVE_GRID_SELL" }),
      Object.freeze({ type: "REJECT_CROSS_STRATEGY_LPR_GRID_SELL_CLAIM" }),
    ]),
    then: Object.freeze({
      gridBuyOwnershipValid: true,
      gridSellOwnershipValid: true,
      gridSellInventoryLotPreserved: true,
      aggressiveRejectsLprCycleIdentity: true,
      lprCannotClaimAggressiveGridSell: true,
      missingInventoryLotRejected: true,
      brokerSubmissionCallCount: 0,
      ownershipReasonIsHumanReadable: true,
    }),
    mustNot: Object.freeze([
      "assign an Aggressive grid order to Conservative or LPR ownership",
      "allow an LPR cycle identity on an Aggressive order",
      "accept a GRID_SELL without its originating BUY Fill inventory-lot identity",
      "call a broker or mutate exchange state",
    ]),
  }),
  execution: Object.freeze({
    executorId: "coin-grabber.aggressive.submission-ownership",
  }),
})
