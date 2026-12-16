import { defineScenario } from "../../../shared/define-scenario.js"
import { DSR_INPUT_SCHEMA } from "../../scenarios/mixed-sell-fill-accounting-factory.js"

const testFile = "apps/harvester/test/scenarios/legacy-position-reducer/mixed-sell-fill-accounting/rs-006-003-multiple-canonical-partial-sell-fills-are-accumu/execution.test.js"
const multiFillTestTitle = "RS-006-003 executes canonical mixed-SELL fill accounting through HSR"
const replayTestFile = "apps/harvester/test/scenarios/legacy-position-reducer/mixed-sell-fill-accounting/rs-006-019-duplicate-terminal-mixed-sell-replay-is-exact-no-op/execution.test.js"
const replayTestTitle = "RS-006-019 executes duplicate terminal mixed-SELL replay through HSR"

const definition = {
    id: "RS-006-003",
    family: "RS-006",
    name: "multiple canonical partial SELL fills are accumulated into one exact atomic recovery/legacy accounting commit",
    priority: "P0",
    authority: [
      "apps/harvester/docs/domain/recovery-seller-scenario-testing.md#rs-006--exact-once-mixed-sell-accounting-and-atomicity-p0",
      "issue-1780: RS-006 required cases 3 and 13",
    ],
    layer: "APPLICATION",
    configFields: [],
    covers: {
      rules: ["RS_CANONICAL_FILL_EXACT_ONCE", "RS_MIXED_ALLOCATION_CONSERVATION", "RS_DUAL_PROJECTION_ATOMICITY"],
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
      type: "reconcile-terminal-mixed-sell-with-complete-canonical-partial-fill-history",
      inputKey: "partialFills",
    }],
    then: {
      applied: true,
      canonicalFillCount: 2,
      recoveryBaseDebit: "5",
      legacyBaseDebit: "0.01",
      totalNetQuoteProceeds: "10.518",
      profitabilityEligible: true,
      sellReservationReleasedAfterCommit: true,
    },
    mustNot: [
      "commit only the first partial Fill",
      "apply either accounting projection before the complete Fill set is reconciled",
      "release the sole SELL reservation before both projections commit",
      "count either canonical Fill or quote commission more than once",
      "attribute the legacy allocation to the recovery Position",
    ],
    subcases: [{
      id: "RS-006-003-A",
      description: "two distinct partial SELL Fills are accumulated and committed from one complete terminal history",
      status: "TEST-MAPPED",
      test: {
        file: testFile,
        title: multiFillTestTitle,
      },
      evidence: null,
    }, {
      id: "RS-006-003-B",
      description: "replaying the same two-Fill terminal mixed-SELL boundary is an exact no-op in both projections",
      status: "TEST-MAPPED",
      test: {
        file: replayTestFile,
        title: replayTestTitle,
      },
      evidence: null,
    }],
    implementation: [
      "apps/harvester/src/strategies/legacy-position-reducer/domain/mixed-sell-fill-allocation.js",
      "apps/harvester/src/strategies/legacy-position-reducer/domain/mixed-sell-fill-reconciliation.js",
      "apps/harvester/src/strategies/legacy-position-reducer/domain/mixed-sell-fill-accounting.js",
      "apps/harvester/src/strategies/legacy-position-reducer/use-cases/create-accounting-workflow.js",
    ],
    test: {
      file: testFile,
      title: multiFillTestTitle,
    },
    status: "TEST-MAPPED",
    evidence: null,
  }
export const scenario = defineScenario({
  ...definition,
  inputSchema: DSR_INPUT_SCHEMA,
  input: Object.freeze({}),
  execution: { executorId: "recovery-seller.mixed-sell-fill-accounting" },
  executable: definition.status !== "BLOCKED" && definition.status !== "UNSUPPORTED",
  executionStatus: definition.status === "BLOCKED" || definition.status === "UNSUPPORTED" ? "BLOCKED" : "EXECUTABLE",
  readinessReasons: Object.freeze(definition.status === "BLOCKED" || definition.status === "UNSUPPORTED" ? ["This scenario is not approved for DSR execution."] : []),
})
