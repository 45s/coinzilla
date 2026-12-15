import { defineScenario } from "../../../shared/define-scenario.js"
import { RUNTIME_FIXTURE, RUNTIME_SCENARIO_READINESS_REASONS, RUNTIME_LINEAUSDT_PRODUCTION_CONFIG_INPUT } from "../../scenarios/runtime-factory.js"

export const scenario = defineScenario({
  id: "RS-RUNTIME-LINEA-PRODUCTION-CONFIG-SELL-001",
  family: "RS-RUNTIME",
  name: "LINEAUSDT operator configuration submits a profitable resting SELL after a confirmed BUY fill",
  priority: "P0",
  authority: ["apps/harvester/docs/domain/legacy-position-reducer-domain-specification.md"],
  layer: "APPLICATION",
  configFields: [],
  covers: {
    rules: [
      "RS_BUY_CONFIRMED_FILL_ONLY",
      "RS_SELL_PROFITABLE_LIMIT_RESTS_BELOW_MARKET",
      "RS_PROFIT_RECOVERY_MINIMUM",
      "RS_PROFIT_LEGACY_NON_NEGATIVE",
      "RS_PROFIT_COMBINED_MINIMUM",
      "RS_SELL_ONE_LIFECYCLE_PER_CYCLE",
      "RS_ACCOUNT_BASE_RESERVATION",
    ],
    decisions: ["RS_SELL_ELIGIBILITY", "RS_SELL_PLAN", "RS_ACCOUNT_ALLOCATION"],
    states: ["ACCUMULATING", "SELL_SUBMITTED"],
    transitions: ["RS_ACCUMULATING_TO_SELL_SUBMITTED"],
    invariants: [
      "RS_STABLE_OWNERSHIP",
      "RS_ONE_SELL_PER_CYCLE",
      "RS_RESERVATION_CONSERVATION",
      "RS_CUSTODY_CONSERVATION",
      "RS_NO_CROSS_SUBSIDY",
    ],
  },
  given: {
    fixture: "operator-maintained production LPR pair configuration with offline exchange-rule fixtures",
    input: RUNTIME_LINEAUSDT_PRODUCTION_CONFIG_INPUT,
  },
  when: [{
    type: "execute-production-runtime-scenario",
    scenarioId: "RS-RUNTIME-LINEA-PRODUCTION-CONFIG-SELL-001",
  }],
  then: {
    decisionOutcome: "SUBMIT",
    actionSide: "SELL",
    actionQuantity: "7003",
    orders: [{
      side: "BUY",
      price: "0.001602",
      quantity: "7000",
    }, {
      side: "SELL",
      price: "0.016017",
      quantity: "7003",
    }],
    buyCommission: {
      grossQuantity: "7000",
      commissionAmount: "7",
      commissionAsset: "LINEA",
    },
    sellSubmittedByBuyFillEvent: true,
    sellRemainedSingleAndUnrepricedAfterMarketTick: true,
  },
  subcases: [],
  mustNot: [
    "skip the first profitable SELL because the market is below the target",
    "use zero maker/taker fees when the production pair config specifies fees",
    "submit a real exchange order",
    "persist to a real account or durable operational store",
  ],
  implementation: ["apps/harvester/test/scenarios/legacy-position-reducer/runtime-scenario.js"],
  test: {
    file: "apps/harvester/test/scenarios/legacy-position-reducer/runtime/rs-runtime-linea-production-config-sell-001/execution.test.js",
    title: "RS-RUNTIME-LINEA-PRODUCTION-CONFIG-SELL-001 executes the operator-maintained LPR configuration through HSR and submits its first SELL",
  },
  status: "PARTIAL",
  evidence: null,
  executionStatus: "EXECUTABLE",
  executable: true,
  readinessReasons: RUNTIME_SCENARIO_READINESS_REASONS,
  inputSchema: RUNTIME_FIXTURE.inputSchema,
  input: RUNTIME_LINEAUSDT_PRODUCTION_CONFIG_INPUT,
  execution: { executorId: "recovery-seller.production-harvester-runtime" },
})
