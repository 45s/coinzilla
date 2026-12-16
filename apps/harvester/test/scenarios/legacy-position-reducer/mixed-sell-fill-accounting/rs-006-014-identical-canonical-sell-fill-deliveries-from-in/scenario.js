import { defineScenario } from "../../../shared/define-scenario.js"
import { DSR_INPUT_SCHEMA } from "../../scenarios/mixed-sell-fill-accounting-factory.js"

const testFile = "apps/harvester/test/scenarios/legacy-position-reducer/mixed-sell-fill-accounting/rs-006-014-identical-canonical-sell-fill-deliveries-from-in/execution.test.js"
const testTitle = "RS-006-014 executes canonical mixed-SELL fill accounting through HSR"

const definition = {
    id: "RS-006-014",
    family: "RS-006",
    name: "identical canonical SELL Fill deliveries from independent sources are staged once",
    priority: "P0",
    authority: [
      "apps/harvester/docs/domain/recovery-seller-scenario-testing.md#rs-006--exact-once-mixed-sell-accounting-and-atomicity-p0",
      "issue-1780: RS-006 REST/stream duplicate Fill identity",
    ],
    layer: "DOMAIN",
    configFields: [],
    covers: {
      rules: ["RS_CANONICAL_FILL_EXACT_ONCE"],
      decisions: [],
      states: [],
      transitions: [],
      invariants: ["RS_EXACT_ONCE"],
    },
    given: {
      sourceDeliveries: ["REST", "USER_DATA_STREAM"],
      canonicalFillTradeId: "rs-multi-fill-sell-trade-1",
      identicalExecutionFacts: true,
    },
    when: [{
      type: "stage-the-same-canonical-sell-fill-from-both-sources",
    }],
    then: {
      applied: false,
      duplicate: true,
      stagedFillCount: 1,
      stagedQuantity: "2.5",
    },
    mustNot: [
      "stage the same canonical exchange Fill twice",
      "increase cumulative executed quantity from duplicate source delivery",
      "create a second recovery/legacy allocation for one exchange Fill",
    ],
    subcases: [{
      id: "RS-006-014-A",
      description: "identical canonical Fill delivery from REST and user-data stream is an exact staging no-op",
      status: "TEST-MAPPED",
      test: {
        file: testFile,
        title: "RS-006-014 executes canonical mixed-SELL fill accounting through HSR",
      },
      evidence: null,
    }],
    implementation: [
      "apps/harvester/src/strategies/legacy-position-reducer/domain/mixed-sell-fill-allocation.js",
      "apps/harvester/src/strategies/legacy-position-reducer/domain/mixed-sell-fill-reconciliation.js",
    ],
    test: {
      file: testFile,
      title: "RS-006-014 executes canonical mixed-SELL fill accounting through HSR",
    },
    status: "PARTIAL",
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
