import { defineScenario } from "../../../shared/define-scenario.js"
import { DSR_INPUT_SCHEMA } from "../../scenarios/mixed-sell-fill-accounting-factory.js"

export const scenario = defineScenario({
  id: "RS-006-019",
  family: "RS-006",
  name: "replaying the exact terminal mixed-SELL reconciliation is an idempotent no-op across both accounting projections",
  priority: "P0",
  authority: [
    "apps/harvester/docs/domain/recovery-seller-scenario-testing.md#rs-006--exact-once-mixed-sell-accounting-and-atomicity-p0",
    "issue-1780: RS-006-003-B duplicate terminal replay",
  ],
  layer: "APPLICATION",
  configFields: [],
  covers: {
    rules: ["RS_CANONICAL_FILL_EXACT_ONCE", "RS_DUAL_PROJECTION_ATOMICITY"],
    decisions: [],
    states: [],
    transitions: [],
    invariants: ["RS_EXACT_ONCE", "RS_DUAL_PROJECTION_ATOMICITY", "RS_QUANTITY_CONSERVATION"],
  },
  given: {
    order: {
      side: "SELL",
      originalQuantity: "5.01",
      strategyId: "legacy-position-reducer",
      purpose: "RECOVERY_SELL",
    },
    partialFills: [
      {
        tradeId: "rs-multi-fill-sell-trade-1",
        quantity: "2.5",
        quoteQuantity: "5.25",
        quoteCommission: "0.001",
      },
      {
        tradeId: "rs-multi-fill-sell-trade-2",
        quantity: "2.51",
        quoteQuantity: "5.271",
        quoteCommission: "0.002",
      },
    ],
    allocations: {
      recoveryQuantity: "5",
      legacyQuantity: "0.01",
    },
  },
  when: [{
    type: "replay-committed-terminal-mixed-sell",
  }],
  then: {
    firstCommitApplied: true,
    duplicateReplayAccepted: true,
    portfolioUnchanged: true,
    legacyPositionUnchanged: true,
    legacyAccountingUnchanged: true,
    orderRegistryUnchanged: true,
    appliedSellFillCount: 2,
    durableCommitCount: 1,
  },
  mustNot: [
    "apply either canonical SELL Fill a second time",
    "mutate either recovery or legacy accounting projection during duplicate replay",
    "release or recreate the already terminal SELL reservation",
    "append a second durable terminal reconciliation fact",
  ],
  subcases: [{
    id: "RS-006-003-B",
    description: "replaying the same two-Fill terminal mixed-SELL boundary is an exact no-op in both projections",
    status: "TEST-MAPPED",
    test: {
      file: "apps/harvester/test/scenarios/legacy-position-reducer/mixed-sell-fill-accounting/rs-006-019-duplicate-terminal-mixed-sell-replay-is-exact-no-op/execution.test.js",
      title: "RS-006-019 executes duplicate terminal mixed-SELL replay through HSR",
    },
    evidence: null,
  }],
  implementation: [
    "apps/harvester/src/strategies/legacy-position-reducer/domain/mixed-sell-fill-reconciliation.js",
    "apps/harvester/src/strategies/legacy-position-reducer/use-cases/create-accounting-workflow.js",
  ],
  test: {
    file: "apps/harvester/test/scenarios/legacy-position-reducer/mixed-sell-fill-accounting/rs-006-019-duplicate-terminal-mixed-sell-replay-is-exact-no-op/execution.test.js",
    title: "RS-006-019 executes duplicate terminal mixed-SELL replay through HSR",
  },
  status: "TEST-MAPPED",
  evidence: null,
  inputSchema: DSR_INPUT_SCHEMA,
  input: Object.freeze({}),
  execution: { executorId: "recovery-seller.mixed-sell-fill-accounting" },
  executable: true,
  executionStatus: "EXECUTABLE",
  readinessReasons: Object.freeze([]),
})
