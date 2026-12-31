import { defineScenario } from "../../shared/define-scenario.js"

export const aggressiveSubmissionOwnershipScenario = defineScenario({
  id: "GC-AGGRESSIVE-SUBMISSION-OWNERSHIP-001",
  family: "GC-AGGRESSIVE-RUNTIME",
  name: "Aggressive grid BUY and SELL ownership remain isolated under the shared strategy submission contract",
  priority: "P0",
  authority: ["apps/harvester/docs/testing/critical-behaviors.json"],
  layer: "APPLICATION",
  configFields: [],
  covers: {
    criticalBehaviors: [
      "AGGRESSIVE_IN_PROCESS_FILL_ACCOUNTING",
      "ORDER_SUBMISSION_UNKNOWN",
    ],
  },
  given: {
    strategyId: "GC-aggressive",
    gridBuy: "a strategy-owned Aggressive Position",
    gridSell: "the same Position and its originating BUY Fill inventory lot",
  },
  when: [
    { type: "VALIDATE_AGGRESSIVE_GRID_BUY_OWNERSHIP" },
    { type: "VALIDATE_AGGRESSIVE_GRID_SELL_OWNERSHIP" },
    { type: "REJECT_LPR_CYCLE_ID_ON_AGGRESSIVE_GRID_SELL" },
    { type: "REJECT_CROSS_STRATEGY_LPR_GRID_SELL_CLAIM" },
  ],
  then: {
    gridBuyOwnershipValid: true,
    gridSellOwnershipValid: true,
    gridSellInventoryLotPreserved: true,
    aggressiveRejectsLprCycleIdentity: true,
    lprCannotClaimAggressiveGridSell: true,
    missingInventoryLotRejected: true,
    brokerSubmissionCallCount: 0,
    ownershipReasonIsHumanReadable: true,
  },
  mustNot: [
    "assign an Aggressive grid order to Conservative or LPR ownership",
    "allow an LPR cycle identity on an Aggressive order",
    "accept a GRID_SELL without its originating BUY Fill inventory-lot identity",
    "call a broker or mutate exchange state",
  ],
  subcases: [],
  implementation: ["apps/harvester/test/scenarios/aggressive/submission-ownership/executor.js"],
  test: {
    file: "apps/harvester/test/scenarios/aggressive/submission-ownership/execution.test.js",
    title: "GC-AGGRESSIVE-SUBMISSION-OWNERSHIP-001 executes the production shared ownership validator through HSR",
  },
  status: "PARTIAL",
  evidence: null,
  executionStatus: "EXECUTABLE",
  executable: true,
  inputSchema: {
    type: "object",
    required: [],
    properties: {},
    additionalProperties: false,
  },
  input: {},
  execution: {
    executorId: "coin-grabber.aggressive.submission-ownership",
  },
})
