import { defineScenario } from "../../../shared/define-scenario.js"
import { RUNTIME_FIXTURE, RUNTIME_SELL_SUBMISSION_INPUT, RUNTIME_SCENARIO_READINESS_REASONS } from "../../scenarios/runtime-factory.js"

export const scenario = defineScenario({
    id: "RS-RUNTIME-SELL-SUBMISSION-001",
    family: "LPR-RUNTIME",
    name: "Production Legacy Position Reducer runtime submits the profitable resting SELL on the confirmed BUY-fill event",
    priority: "P0",
    authority: ["apps/harvester/docs/strategies/lpr/legacy-position-reducer-domain-specification.md"],
    layer: "APPLICATION",
    configFields: [],
    covers: {
      rules: [
        "LPR_BUY_CONFIRMED_FILL_ONLY",
        "LPR_BUY_ACTUAL_QUOTE_COST",
        "LPR_SELL_ONE_LIFECYCLE_PER_CYCLE",
        "LPR_SELL_PROFITABLE_LIMIT_RESTS_BELOW_MARKET",
        "LPR_PROFIT_RECOVERY_MINIMUM",
        "LPR_PROFIT_LEGACY_NON_NEGATIVE",
        "LPR_PROFIT_COMBINED_MINIMUM",
      ],
      decisions: [
        "LPR_BUY_ELIGIBILITY",
        "LPR_SELL_ELIGIBILITY",
        "LPR_SELL_PLAN",
      ],
      states: ["ACCUMULATING", "SELL_SUBMITTED"],
      transitions: ["LPR_ACCUMULATING_TO_SELL_SUBMITTED"],
      invariants: [
        "LPR_STABLE_OWNERSHIP",
        "LPR_ONE_SELL_PER_CYCLE",
        "LPR_RESERVATION_CONSERVATION",
      ],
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
          type: "LIMIT_MAKER",
          price: "1.999",
          quantity: "5",
        },
        {
          side: "SELL",
          type: "LIMIT_MAKER",
          price: "2.041",
          quantity: "55",
        },
      ],
      brokerSubmissionCallCount: 2,
      buySubmissionCallCount: 1,
      sellSubmissionCallCount: 1,
      userDataQueueDrained: true,
      sellSubmittedByBuyFillEvent: true,
      sellRemainedSingleAndUnrepricedAfterMarketTick: true,
      stopFactAppended: false,
    },
    mustNot: [
      "wait for the later market tick to create the first eligible recovery SELL",
      "duplicate or reprice the reserved SELL after a subsequent market update",
      "submit the SELL without resolving current normalized dynamic price bounds",
      "weaken the original profitable SELL floor to enter the broker permitted interval",
      "submit a real exchange order",
      "persist to a real account or durable operational store",
    ],
    subcases: [{
      id: "RS-RUNTIME-SELL-SUBMISSION-001-A",
      description: "the confirmed BUY-fill event submits the recovery SELL at 2.041 USDT after the normalized broker interval raises the independently calculated 2.039 USDT profitable floor ((1.999 × 5 + 0.2) ÷ 5); the later 12.3 USDT market tick preserves the same order identity and limit without a duplicate submission",
      status: "TEST-MAPPED",
      test: {
        file: "apps/harvester/test/scenarios/legacy-position-reducer/runner-adapter.scenario.test.js",
        title: "LPR DSR adapter executes the canonical runtime definition through the shared executor contract",
      },
      evidence: null,
    }],
    implementation: ["apps/harvester/test/scenarios/legacy-position-reducer/executors/production-harvester-runtime.js"],
    test: {
      file: "apps/harvester/test/scenarios/legacy-position-reducer/runner-adapter.scenario.test.js",
      title: "LPR DSR adapter executes the canonical runtime definition through the shared executor contract",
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
