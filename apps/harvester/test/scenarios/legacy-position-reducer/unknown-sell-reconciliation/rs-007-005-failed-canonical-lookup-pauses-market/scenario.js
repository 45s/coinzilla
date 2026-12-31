import { defineScenario } from "../../../shared/define-scenario.js"

const testFile = "apps/harvester/test/scenarios/legacy-position-reducer/unknown-sell-reconciliation/rs-007-005-failed-canonical-lookup-pauses-market/execution.test.js"
const testTitle = "RS-007-005 executes failed UNKNOWN SELL reconciliation and market pause through HSR"

export const scenario = defineScenario({
  id: "RS-007-005",
  family: "RS-007",
  name: "a failed canonical lookup for an UNKNOWN SELL pauses the affected market and preserves the reconciliation failure",
  priority: "P0",
  authority: [
    "apps/harvester/docs/strategies/lpr/legacy-position-reducer-domain-specification.md",
    "issue-1780: RS-007 UNKNOWN SELL reconciliation failure must fail closed",
  ],
  layer: "APPLICATION",
  configFields: [],
  covers: {
    rules: [
      "RS_UNKNOWN_OUTCOME_NO_RETRY",
      "RS_STOP_BLOCKS_NEW_BUY_SPENDING",
      "RS_SELL_ONE_LIFECYCLE_PER_CYCLE",
    ],
    decisions: ["RS_TERMINAL_RECONCILIATION", "RS_STOP_GATE"],
    states: ["UNRESOLVED", "RECONCILIATION_REQUIRED"],
    transitions: [
      "RS_SELL_SUBMITTED_TO_RECONCILIATION_REQUIRED",
      "RS_RECONCILIATION_REQUIRED_TO_UNRESOLVED",
    ],
    invariants: [
      "RS_STABLE_OWNERSHIP",
      "RS_RESERVATION_CONSERVATION",
      "RS_RECONCILIATION_CONTINUES",
    ],
  },
  given: {
    input: {
      lookupOutcome: "FAILED",
      symbol: "ADAUSDT",
      marketId: "ada-market",
      clientOrderId: "lpr-sell-1",
      positionId: "position-1",
      cycleId: "cycle-1",
      reconciliationError: "Canonical REST reconciliation is unavailable.",
    },
  },
  when: [{
    type: "reconcile-unknown-sell-through-production-workflow",
    inputKey: "input",
  }],
  then: {
    ok: false,
    activeSellClientOrderId: null,
    activeSellStatus: null,
    deferred: false,
    pauseCount: 1,
    pauseReason: "RS_SELL_UNKNOWN_RECONCILIATION_FAILED",
    failureStage: "RS_SELL_UNKNOWN_RECONCILIATION",
    failureRetryable: true,
    reconciliationCallCount: 1,
    reconciliationRequest: {
      symbol: "ADAUSDT",
      marketId: "ada-market",
      strategyId: "legacy-position-reducer",
      positionId: "position-1",
      cycleId: "cycle-1",
      reconcileOnly: true,
    },
  },
  mustNot: [
    "continue new BUY spending after canonical reconciliation fails",
    "release or replace the UNKNOWN SELL reservation",
    "treat an unavailable canonical lookup as an authoritative rejection",
    "silently continue without pausing the affected market",
  ],
  subcases: [{
    id: "RS-007-005-A",
    description: "canonical reconciliation provider failure is surfaced as retryable UNKNOWN reconciliation failure and pauses the exact affected market",
    status: "TEST-MAPPED",
    test: {
      file: testFile,
      title: testTitle,
    },
    evidence: null,
  }],
  implementation: [
    "apps/harvester/src/strategies/legacy-position-reducer/use-cases/create-unknown-sell-reconciliation-workflow.js",
  ],
  test: {
    file: testFile,
    title: testTitle,
  },
  status: "TEST-MAPPED",
  evidence: null,
  inputSchema: Object.freeze({
    type: "object",
    required: [],
    properties: Object.freeze({}),
    additionalProperties: false,
  }),
  input: Object.freeze({}),
  execution: { executorId: "recovery-seller.unknown-sell-reconciliation" },
  executable: true,
  executionStatus: "EXECUTABLE",
  readinessReasons: Object.freeze([]),
})
