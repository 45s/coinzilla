import { defineScenario } from "../../../shared/define-scenario.js"
import {
  RUNTIME_ADAUSDT_EXTERNAL_ORDER_BLOCK_INPUT,
  RUNTIME_FIXTURE,
  RUNTIME_SCENARIO_READINESS_REASONS,
} from "../../scenarios/runtime-factory.js"

export const scenario = defineScenario({
  id: "RS-RUNTIME-ADA-EXTERNAL-ORDER-BLOCK-001",
  configFields: [],
  family: "LPR-RUNTIME",
  name: "Production ADAUSDT LPR runtime reports WAITING for its pair-specific external-order BLOCK policy",
  priority: "P0",
  authority: [
    "apps/harvester/docs/strategies/lpr/legacy-position-reducer-domain-specification.md",
    "apps/harvester/docs/strategies/lpr/legacy-position-reducer-scenario-testing.md",
  ],
  layer: "APPLICATION",
  covers: {
    rules: [
      "LPR_RECONCILIATION_CONTINUES",
      "LPR_STRATEGY_OWNERSHIP_ISOLATION",
    ],
    decisions: ["LPR_BUY_ELIGIBILITY"],
    states: ["ACCUMULATING"],
    transitions: [],
    invariants: ["LPR_STABLE_OWNERSHIP"],
  },
  given: {
    fixture: RUNTIME_FIXTURE.name,
    input: RUNTIME_ADAUSDT_EXTERNAL_ORDER_BLOCK_INPUT,
  },
  when: [{
    type: "evaluate-production-runtime-market-event",
    scenarioId: "RS-RUNTIME-ADA-EXTERNAL-ORDER-BLOCK-001",
  }],
  then: {
    decisionOutcome: "WAIT",
    decisionReasonCode: "RECONCILIATION_INCOMPLETE",
    strategyHealthStatus: "WAITING",
    strategyHealthReasonCode: "RECONCILIATION_INCOMPLETE",
    strategyEvaluationCount: 2,
    accountOpenOrdersReadiness: "BLOCKED",
    externalOrderSymbols: ["ADAUSDT"],
    externalOpenOrderCount: 1,
    submissionIntentCount: 0,
    brokerMutationCount: 0,
    submittedOrderCount: 0,
  },
  mustNot: [
    "submit a real exchange order",
    "create an LPR order intent while same-symbol external-order reconciliation is incomplete",
    "adopt, cancel, or modify the external ADAUSDT order",
  ],
  subcases: [],
  implementation: [
    "apps/harvester/test/scenarios/legacy-position-reducer/executors/production-harvester-runtime-ports.js",
    "apps/harvester/test/scenarios/legacy-position-reducer/executors/production-harvester-runtime-execution.js",
  ],
  test: {
    file: "apps/harvester/test/scenarios/legacy-position-reducer/runtime/rs-runtime-ada-external-order-block-001-production-lpr-honors-its-pair-policy/execution.test.js",
    title: "RS-RUNTIME-ADA-EXTERNAL-ORDER-BLOCK-001 executes the canonical production LPR no-action decision through HSR",
  },
  status: "PARTIAL",
  evidence: null,
  executionStatus: "EXECUTABLE",
  executable: true,
  readinessReasons: RUNTIME_SCENARIO_READINESS_REASONS,
  inputSchema: RUNTIME_FIXTURE.inputSchema,
  input: RUNTIME_ADAUSDT_EXTERNAL_ORDER_BLOCK_INPUT,
  execution: {
    executorId: "legacy-position-reducer.production-runtime-no-action",
  },
})
