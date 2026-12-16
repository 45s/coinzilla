import { defineScenario } from "../../../shared/define-scenario.js"
import { DSR_INPUT_SCHEMA } from "../../scenarios/mixed-sell-fill-accounting-factory.js"

const testFile = "apps/harvester/test/scenarios/legacy-position-reducer/mixed-sell-fill-accounting/rs-006-016-terminal-sell-accounting-fails-closed-until-cano/execution.test.js"
const testTitle = "RS-006-016 executes canonical mixed-SELL fill accounting through HSR"

const definition = {
    id: "RS-006-016",
    family: "RS-006",
    name: "terminal SELL accounting fails closed until canonical Fill history covers the full executed quantity",
    priority: "P0",
    authority: [
      "apps/harvester/docs/domain/recovery-seller-scenario-testing.md#rs-006--exact-once-mixed-sell-accounting-and-atomicity-p0",
      "issue-1780: RS-006 complete canonical terminal Fill history",
    ],
    layer: "APPLICATION",
    configFields: [],
    covers: {
      rules: ["RS_CANONICAL_FILL_EXACT_ONCE", "RS_MIXED_ALLOCATION_CONSERVATION"],
      decisions: [],
      states: [],
      transitions: [],
      invariants: ["RS_EXACT_ONCE", "RS_RESERVATION_CONSERVATION"],
    },
    given: {
      terminalOrderExecutedQuantity: "5.01",
      canonicalFillHistoryQuantity: "2.5",
      terminalOrderStatus: "FILLED",
    },
    when: [{
      type: "reconcile-terminal-mixed-sell-with-incomplete-canonical-fill-history",
    }],
    then: {
      applied: false,
      recoveryProjectionPublished: false,
      legacyProjectionPublished: false,
      sellReservationRetained: true,
      durableReconciliationAppendCalled: false,
    },
    mustNot: [
      "treat a partial REST or stream Fill page as complete terminal execution history",
      "publish either accounting projection from an incomplete Fill set",
      "release the sole SELL reservation before all executed quantity is reconciled",
    ],
    subcases: [{
      id: "RS-006-016-A",
      description: "a terminal order with only partial canonical Fill history leaves accounting and reservation unchanged",
      status: "TEST-MAPPED",
      test: {
        file: testFile,
        title: "RS-006-016 executes canonical mixed-SELL fill accounting through HSR",
      },
      evidence: null,
    }],
    implementation: [
      "apps/harvester/src/strategies/legacy-position-reducer/domain/mixed-sell-fill-reconciliation.js",
      "apps/harvester/src/strategies/legacy-position-reducer/use-cases/create-accounting-workflow.js",
    ],
    test: {
      file: testFile,
      title: "RS-006-016 executes canonical mixed-SELL fill accounting through HSR",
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
