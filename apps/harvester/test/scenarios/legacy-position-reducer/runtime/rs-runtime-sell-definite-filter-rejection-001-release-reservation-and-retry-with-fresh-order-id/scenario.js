import { defineScenario } from "../../../shared/define-scenario.js"
import {
  RUNTIME_FIXTURE,
  RUNTIME_SELL_SUBMISSION_INPUT,
  RUNTIME_SCENARIO_READINESS_REASONS,
} from "../../scenarios/runtime-factory.js"

export const scenario = defineScenario({
  id: "RS-RUNTIME-SELL-DEFINITE-FILTER-REJECTION-001",
  family: "RS-RUNTIME",
  name: "A definite Binance SELL filter rejection releases only its unacknowledged LPR reservation and permits a fresh profitable SELL",
  priority: "P0",
  authority: [
    "apps/harvester/docs/domain/legacy-position-reducer-domain-specification.md",
    "apps/harvester/docs/exchange-trading-constraints.md",
  ],
  layer: "APPLICATION",
  configFields: [],
  covers: {
    rules: [
      "RS_SELL_DEFINITE_SUBMISSION_REJECTION_RELEASES_EXACT_RESERVATION",
      "RS_SELL_ONE_LIFECYCLE_PER_CYCLE",
      "RS_UNKNOWN_OUTCOME_NO_RETRY",
      "RS_ACCOUNT_BASE_RESERVATION",
    ],
    decisions: [
      "RS_ORDER_LIFECYCLE",
      "RS_SELL_ELIGIBILITY",
      "RS_SELL_PLAN",
    ],
    states: [
      "SELL_SUBMITTED",
      "ACCUMULATING",
    ],
    transitions: [
      "RS_ACCUMULATING_TO_SELL_SUBMITTED",
      "RS_SELL_SUBMITTED_TO_ACCUMULATING_ON_DEFINITE_REJECTION",
    ],
    invariants: [
      "RS_STABLE_OWNERSHIP",
      "RS_ONE_SELL_PER_CYCLE",
      "RS_RESERVATION_CONSERVATION",
      "RS_DEFINITE_REJECTION_RELEASES_ONLY_MATCHING_UNACKNOWLEDGED_RESERVATION",
    ],
  },
  given: {
    fixture: RUNTIME_FIXTURE.name,
    input: RUNTIME_SELL_SUBMISSION_INPUT,
  },
  when: [{
    type: "execute-production-runtime-scenario",
    scenarioId: "RS-RUNTIME-SELL-DEFINITE-FILTER-REJECTION-001",
  }],
  then: {
    initialSubmissionRejected: true,
    initialRejectionHandled: true,
    initialRejectionReasonCode: "DEFINITE_EXCHANGE_FILTER_REJECTED",
    reservationReleasedAfterRejection: true,
    retryUsedNewClientOrderId: true,
    retrySubmitted: true,
    retrySellPrice: "2.039",
    retrySellQuantity: "55",
    submittedOrderCount: 1,
    brokerSubmissionCallCount: 2,
    filterRefreshCount: 1,
    filterRefreshSymbols: ["ARBUSDT"],
    stopFactAppended: false,
    buyAdmissionBlocked: false,
    sellAdmissionBlocked: false,
    orders: [{
      side: "SELL",
      price: "2.039",
      quantity: "55",
    }],
  },
  mustNot: [
    "lower the independently calculated profitable SELL floor to bypass PERCENT_PRICE_BY_SIDE",
    "retry the same rejected clientOrderId",
    "retain the never-accepted PENDING order or its cycle reservation after a durably recorded definite rejection",
    "convert a definite pre-acceptance rejection into UNKNOWN or account STOP",
    "release an acknowledged or outcome-unknown SELL reservation",
    "submit a real exchange order or persist to a real account",
  ],
  subcases: [],
  implementation: [
    "apps/harvester/src/infrastructure/brokers/binance-broker-adapter.js",
    "apps/harvester/src/strategies/legacy-position-reducer/use-cases/sell-cycle-reservations.js",
    "apps/harvester/src/strategies/legacy-position-reducer/use-cases/order-callbacks.js",
    "apps/harvester/src/strategies/legacy-position-reducer/use-cases/create-order-submitter.js",
    "apps/harvester/test/scenarios/legacy-position-reducer/runtime-scenario.js",
  ],
  test: {
    file: "apps/harvester/test/scenarios/legacy-position-reducer/runtime/rs-runtime-sell-definite-filter-rejection-001-release-reservation-and-retry-with-fresh-order-id/execution.test.js",
    title: "RS-RUNTIME-SELL-DEFINITE-FILTER-REJECTION-001 executes its canonical production LPR runtime behavior through HSR",
  },
  status: "PARTIAL",
  evidence: null,
  executionStatus: "EXECUTABLE",
  executable: true,
  readinessReasons: RUNTIME_SCENARIO_READINESS_REASONS,
  inputSchema: RUNTIME_FIXTURE.inputSchema,
  input: RUNTIME_SELL_SUBMISSION_INPUT,
  execution: { executorId: "recovery-seller.production-runtime" },
})
