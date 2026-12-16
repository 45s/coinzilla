import { defineScenario } from "../../../shared/define-scenario.js"
import { DSR_INPUT_SCHEMA } from "../../scenarios/mixed-sell-fill-accounting-factory.js"

const testFile = "apps/harvester/test/scenarios/legacy-position-reducer/mixed-sell-fill-accounting/rs-006-015-conflicting-canonical-sell-fill-facts-from-indep/execution.test.js"
const testTitle = "RS-006-015 executes canonical mixed-SELL fill accounting through HSR"

const definition = {
    id: "RS-006-015",
    family: "RS-006",
    name: "conflicting canonical SELL Fill facts from independent sources are rejected without changing staged accounting",
    priority: "P0",
    authority: [
      "apps/harvester/docs/domain/recovery-seller-scenario-testing.md#rs-006--exact-once-mixed-sell-accounting-and-atomicity-p0",
      "issue-1780: RS-006 conflicting REST/stream Fill facts",
    ],
    layer: "DOMAIN",
    configFields: [],
    covers: {
      rules: ["RS_CANONICAL_FILL_EXACT_ONCE"],
      decisions: [],
      states: [],
      transitions: [],
      invariants: ["RS_CONFLICT_REJECTION", "RS_EXACT_ONCE"],
    },
    given: {
      acceptedFillTradeId: "rs-multi-fill-sell-trade-1",
      acceptedQuantity: "2.5",
      conflictingReplayQuantity: "2.49",
      sourceDeliveries: ["REST", "USER_DATA_STREAM"],
    },
    when: [{
      type: "stage-a-conflicting-sell-fill-with-the-same-canonical-identity",
    }],
    then: {
      rejected: true,
      errorCode: "RS_MIXED_SELL_RECONCILIATION_ALLOCATION_CONFLICT",
      stagedFillCountUnchanged: true,
      stagedQuantityUnchanged: "2.5",
    },
    mustNot: [
      "replace accepted exchange execution facts with conflicting source data",
      "silently choose one of two conflicting execution payloads",
      "mutate the accepted staged Fill set after conflict detection",
    ],
    subcases: [{
      id: "RS-006-015-A",
      description: "same canonical Fill identity with a different execution quantity is rejected as a conflict",
      status: "TEST-MAPPED",
      test: {
        file: testFile,
        title: "RS-006-015 executes canonical mixed-SELL fill accounting through HSR",
      },
      evidence: null,
    }],
    implementation: [
      "apps/harvester/src/strategies/legacy-position-reducer/domain/mixed-sell-fill-allocation.js",
      "apps/harvester/src/strategies/legacy-position-reducer/domain/mixed-sell-fill-reconciliation.js",
    ],
    test: {
      file: testFile,
      title: "RS-006-015 executes canonical mixed-SELL fill accounting through HSR",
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
