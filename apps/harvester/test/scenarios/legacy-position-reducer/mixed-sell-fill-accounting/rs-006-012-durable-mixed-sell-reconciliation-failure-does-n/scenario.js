import { defineScenario } from "../../../shared/define-scenario.js"
import { DSR_INPUT_SCHEMA } from "../../scenarios/mixed-sell-fill-accounting-factory.js"

const testFile = "apps/harvester/test/scenarios/legacy-position-reducer/mixed-sell-fill-accounting/rs-006-012-durable-mixed-sell-reconciliation-failure-does-n/execution.test.js"
const testTitle = "RS-006-012 executes canonical mixed-SELL fill accounting through HSR"

const definition = {
    id: "RS-006-012",
    family: "RS-006",
    name: "durable mixed SELL reconciliation failure does not publish either accounting projection or release the sole SELL reservation",
    priority: "P0",
    authority: [
      "apps/harvester/docs/domain/recovery-seller-scenario-testing.md#rs-006--exact-once-mixed-sell-accounting-and-atomicity-p0",
      "issue-1780: RS-006 durable transaction barrier",
    ],
    layer: "APPLICATION",
    configFields: [],
    covers: {
      rules: ["RS_DUAL_PROJECTION_ATOMICITY", "RS_CANONICAL_FILL_EXACT_ONCE"],
      decisions: [],
      states: [],
      transitions: [],
      invariants: ["RS_DUAL_PROJECTION_ATOMICITY", "RS_RESERVATION_CONSERVATION"],
    },
    given: {
      completeTerminalFillHistory: true,
      durableReconciliationAppend: "FAILED",
      reservedSellOrder: "rs-multi-fill-sell-client",
    },
    when: [{
      type: "reconcile-terminal-mixed-sell-with-durable-append-failure",
    }],
    then: {
      applied: false,
      recoveryProjectionPublished: false,
      legacyProjectionPublished: false,
      orderRegistryPublished: false,
      sellReservationRetained: true,
    },
    mustNot: [
      "publish Portfolio or legacy accounting before durable terminal fact append succeeds",
      "release the active SELL reservation after a failed durable append",
      "implicitly retry an ambiguous durable append",
    ],
    subcases: [{
      id: "RS-006-012-A",
      description: "a failed durable terminal reconciliation append leaves Portfolio, legacy projections and the SELL reservation unchanged",
      status: "TEST-MAPPED",
      test: {
        file: testFile,
        title: "RS-006-012 executes canonical mixed-SELL fill accounting through HSR",
      },
      evidence: null,
    }],
    implementation: [
      "apps/harvester/src/strategies/legacy-position-reducer/domain/mixed-sell-fill-accounting.js",
      "apps/harvester/src/strategies/legacy-position-reducer/use-cases/create-accounting-workflow.js",
    ],
    test: {
      file: testFile,
      title: "RS-006-012 executes canonical mixed-SELL fill accounting through HSR",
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
