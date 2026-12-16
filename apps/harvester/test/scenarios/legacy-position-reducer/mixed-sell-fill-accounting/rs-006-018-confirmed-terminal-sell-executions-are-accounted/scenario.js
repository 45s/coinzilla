import { defineScenario } from "../../../shared/define-scenario.js"
import { DSR_INPUT_SCHEMA } from "../../scenarios/mixed-sell-fill-accounting-factory.js"

const testFile = "apps/harvester/test/scenarios/legacy-position-reducer/mixed-sell-fill-accounting/rs-006-018-confirmed-terminal-sell-executions-are-accounted/execution.test.js"
const testTitle = "RS-006-018 executes canonical mixed-SELL fill accounting through HSR"

const definition = {
    id: "RS-006-018",
    family: "RS-006",
    name: "confirmed terminal SELL executions are accounted even when realized profitability misses minProfit",
    priority: "P0",
    authority: [
      "apps/harvester/docs/domain/recovery-seller-scenario-testing.md#rs-006--exact-once-mixed-sell-accounting-and-atomicity-p0",
      "issue-1780: RS-006 actual execution accounting is independent from profitability eligibility",
    ],
    layer: "APPLICATION",
    configFields: [],
    covers: {
      rules: ["RS_CANONICAL_FILL_EXACT_ONCE", "RS_PROFIT_COMBINED_MINIMUM"],
      decisions: [],
      states: [],
      transitions: [],
      invariants: ["RS_EXACT_ONCE", "RS_DUAL_PROJECTION_ATOMICITY"],
    },
    given: {
      completeTerminalFillHistory: true,
      minProfit: "100",
      realizedNetProfitBelowMinProfit: true,
    },
    when: [{
      type: "reconcile-terminal-mixed-sell-after-profitability-miss",
    }],
    then: {
      applied: true,
      profitabilityEligible: false,
      recoveryFillAccounted: true,
      legacyFillAccounted: true,
      sellReservationReleasedAfterCommit: true,
    },
    mustNot: [
      "discard confirmed exchange Fill facts because the profitability gate failed",
      "leave recovery and legacy projections inconsistent after a confirmed terminal execution",
      "retain a completed SELL reservation after the full terminal Fill set is durably committed",
    ],
    subcases: [{
      id: "RS-006-018-A",
      description: "both confirmed allocation slices commit while the mixed SELL remains ineligible below minProfit",
      status: "TEST-MAPPED",
      test: {
        file: testFile,
        title: "RS-006-018 executes canonical mixed-SELL fill accounting through HSR",
      },
      evidence: null,
    }],
    implementation: [
      "apps/harvester/src/strategies/legacy-position-reducer/domain/mixed-sell-fill-accounting.js",
      "apps/harvester/src/strategies/legacy-position-reducer/use-cases/create-accounting-workflow.js",
    ],
    test: {
      file: testFile,
      title: "RS-006-018 executes canonical mixed-SELL fill accounting through HSR",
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
