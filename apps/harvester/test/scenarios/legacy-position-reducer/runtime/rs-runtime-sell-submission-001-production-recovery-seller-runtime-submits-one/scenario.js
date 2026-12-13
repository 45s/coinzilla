import { defineScenario } from "../../../shared/define-scenario.js"
import { RUNTIME_FIXTURE, RUNTIME_SELL_SUBMISSION_INPUT, RUNTIME_SCENARIO_READINESS_REASONS } from "../../scenarios/runtime-factory.js"

export const scenario = defineScenario({
    id: "RS-RUNTIME-SELL-SUBMISSION-001",
    family: "RS-RUNTIME",
    name: "Production Legacy Position Reducer runtime submits one authorized recovery SELL",
    priority: "P0",
    authority: ["apps/harvester/docs/domain/recovery-seller-domain-specification.md"],
    layer: "APPLICATION",
    configFields: [],
    covers: {
      rules: [],
      decisions: [],
      states: [],
      transitions: [],
      invariants: [],
    },
    given: {
      fixture: RUNTIME_FIXTURE.name,
      input: RUNTIME_SELL_SUBMISSION_INPUT,
    },
    when: [{
      type: "execute-production-runtime-scenario",
      scenarioId: "RS-RUNTIME-SELL-SUBMISSION-001",
    }],
    then: {
      scenarioId: "RS-RUNTIME-SELL-SUBMISSION-001",
      productionAssertionsPass: true,
      orders: [
        {
          side: "BUY",
          price: "1.999",
          quantity: "5",
        },
        {
          side: "SELL",
          price: "12.3",
          quantity: "55",
        },
      ],
      brokerSubmissionCallCount: 2,
      buySubmissionCallCount: 1,
      sellSubmissionCallCount: 1,
      userDataQueueDrained: true,
      stopFactAppended: false,
    },
    mustNot: [
      "submit a real exchange order",
      "persist to a real account or durable operational store",
    ],
    subcases: [],
    implementation: ["apps/harvester/test/scenarios/legacy-position-reducer/executors/production-harvester-runtime.js"],
    test: {
      file: "apps/harvester/test/scenarios/legacy-position-reducer/runner-adapter.scenario.test.js",
      title: "RS DSR adapter executes the canonical runtime definition through the shared executor contract",
    },
    status: "PARTIAL",
    evidence: null,
    executionStatus: "EXECUTABLE",
    executable: true,
    readinessReasons: RUNTIME_SCENARIO_READINESS_REASONS,
    inputSchema: RUNTIME_FIXTURE.inputSchema,
    input: RUNTIME_SELL_SUBMISSION_INPUT,
    execution: { executorId: "recovery-seller.production-harvester-runtime" },
  })
