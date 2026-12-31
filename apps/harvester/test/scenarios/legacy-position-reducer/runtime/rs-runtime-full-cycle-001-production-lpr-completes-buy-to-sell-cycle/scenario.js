import { defineScenario } from "../../../shared/define-scenario.js"
import {
  RUNTIME_FIXTURE,
  RUNTIME_SELL_SUBMISSION_INPUT,
  RUNTIME_SCENARIO_READINESS_REASONS,
} from "../../scenarios/runtime-factory.js"
import { StrategyId } from "../../../../../src/shared/domain/strategy-ids.js"

const EXPECTED_STATE = Object.freeze({
  "buyOrderSubmitted": true,
  "sellOrderSubmitted": true,
  "buyOrderStatus": "FILLED",
  "sellOrderStatus": "FILLED",
  "sellOrderStrategyId": "legacy-position-reducer",
  "recoveryBuyOrderStatus": "FILLED",
  "recoveryBuyExecutedQuantity": "5",
  "sellExecutedQuantity": "55",
  "brokerSubmissionCallCount": 2,
  "sellSubmissionCallCount": 1,
  "brokerFillCount": 2,
  "portfolioAppliedFillCount": 2,
  "sellOrderOwnership": {
    "strategyId": "legacy-position-reducer",
    "purpose": "RECOVERY_SELL",
    "positionIdPresent": true,
    "cycleIdPresent": true
  },
  "lprTerminalReconciliationFactCount": 1,
  "lprTerminalReconciliationFacts": [
    {
      "terminalStatus": "FILLED",
      "accountingApplied": true,
      "eligible": true,
      "appliedFillCount": 1
    }
  ]
})

const GRAPH = Object.freeze({
  startNodeId: "start",
  maxTransitions: 4,
  nodes: [
    {
      id: "start",
      kind: "STATE",
    },
    {
      id: "initial-buy-open",
      kind: "STATE",
    },
    {
      id: "buy-filled",
      kind: "STATE",
    },
    {
      id: "recovery-sell-open",
      kind: "STATE",
    },
    {
      id: "cycle-closed",
      kind: "TERMINAL",
      expectedState: EXPECTED_STATE,
    },
  ],
  transitions: [
    {
      id: "submit-initial-buy",
      from: "start",
      to: "initial-buy-open",
      eventType: "MARKET_TICK",
    },
    {
      id: "account-initial-buy-fill",
      from: "initial-buy-open",
      to: "buy-filled",
      eventType: "BUY_FILL",
    },
    {
      id: "submit-recovery-sell",
      from: "buy-filled",
      to: "recovery-sell-open",
      eventType: "MARKET_TICK",
    },
    {
      id: "account-recovery-sell-fill",
      from: "recovery-sell-open",
      to: "cycle-closed",
      eventType: "SELL_FILL",
    },
  ],
})

export const scenario = defineScenario({
  id: "RS-RUNTIME-FULL-CYCLE-001",
  family: "LPR-RUNTIME",
  name: "Production LPR completes a BUY-fill to recovery SELL-fill cycle through Harvester accounting and durable reconciliation",
  priority: "P0",
  authority: ["apps/harvester/docs/strategies/lpr/legacy-position-reducer-domain-specification.md"],
  layer: "APPLICATION",
  configFields: [],
  covers: {
    rules: [
      "LPR_BUY_CONFIRMED_FILL_ONLY",
      "LPR_BUY_ACTUAL_QUOTE_COST",
      "LPR_SELL_ONE_LIFECYCLE_PER_CYCLE",
      "LPR_CANONICAL_FILL_EXACT_ONCE",
      "LPR_PROFIT_RECOVERY_MINIMUM",
      "LPR_RECONCILIATION_CONTINUES",
    ],
    decisions: [
      "LPR_BUY_ELIGIBILITY",
      "LPR_SELL_ELIGIBILITY",
      "LPR_SELL_PLAN",
      "LPR_TERMINAL_RECONCILIATION",
    ],
    states: ["ACCUMULATING", "SELL_SUBMITTED", "CLOSED"],
    transitions: [
      "LPR_ACCUMULATING_TO_SELL_SUBMITTED",
      "LPR_RECONCILED_FILLED_TO_CLOSED",
    ],
    invariants: [
      "LPR_STABLE_OWNERSHIP",
      "LPR_ONE_SELL_PER_CYCLE",
      "LPR_EXACT_ONCE",
      "LPR_RESERVATION_CONSERVATION",
      "LPR_CYCLE_CLOSURE_GUARD",
    ],
    criticalBehaviors: [
      "ORDER_SUBMISSION_UNKNOWN",
      "LEGACY_POSITION_REDUCER_ORDER_SUBMISSION_OWNERSHIP",
      "LEGACY_POSITION_REDUCER_ACCOUNTING_AND_RECONCILIATION",
    ],
  },
  given: {
    fixture: RUNTIME_FIXTURE.name,
    input: RUNTIME_SELL_SUBMISSION_INPUT,
  },
  when: [
    { type: "MARKET_TICK",
price: "2" },
    {
      type: "BUY_FILL",
      strategyId: StrategyId.LEGACY_POSITION_REDUCER,
      price: "2",
      quantity: "5",
    },
    { type: "MARKET_TICK",
price: "12.3" },
    {
      type: "SELL_FILL",
      strategyId: StrategyId.LEGACY_POSITION_REDUCER,
      price: "2.041",
      quantity: "55",
    },
  ],
  then: EXPECTED_STATE,
  mustNot: [
    "submit a real exchange order",
    "persist to a real account or external durable store",
    "attribute the recovery SELL to Conservative or Aggressive ownership",
    "complete the LPR cycle before terminal SELL accounting and durable reconciliation commit",
  ],
  subcases: [],
  implementation: [
    "apps/harvester/test/scenarios/legacy-position-reducer/executors/production-harvester-runtime-execution.js",
    "apps/harvester/test/scenarios/legacy-position-reducer/executors/production-harvester-runtime-ports.js",
  ],
  test: {
    file: "apps/harvester/test/scenarios/legacy-position-reducer/runtime/rs-runtime-full-cycle-001-production-lpr-completes-buy-to-sell-cycle/execution.test.js",
    title: "RS-RUNTIME-FULL-CYCLE-001 executes the complete production LPR BUY-to-SELL lifecycle through HSR",
  },
  relatedRequirements: [],
  relatedCriticalBehaviors: [
    "ORDER_SUBMISSION_UNKNOWN",
    "LEGACY_POSITION_REDUCER_ORDER_SUBMISSION_OWNERSHIP",
    "LEGACY_POSITION_REDUCER_ACCOUNTING_AND_RECONCILIATION",
  ],
  status: "PARTIAL",
  evidence: null,
  executionStatus: "EXECUTABLE",
  executable: true,
  readinessReasons: RUNTIME_SCENARIO_READINESS_REASONS,
  inputSchema: RUNTIME_FIXTURE.inputSchema,
  input: RUNTIME_SELL_SUBMISSION_INPUT,
  graph: GRAPH,
  execution: {
    executorId: "legacy-position-reducer.production-harvester-runtime",
  },
})
