import { defineScenario } from "../../../shared/define-scenario.js"
import { CONSERVATIVE_SCENARIO_DEFAULTS } from "../../registry/defaults.js"

export const scenario = defineScenario({
    ...CONSERVATIVE_SCENARIO_DEFAULTS,
    id: "CON-DECISION-001",
    inputSchema: {
      type: "object",
      required: [],
      additionalProperties: false,
      properties: {},
    },
    input: {},
    execution: {
      executorId: "conservative.strategy-decisions",
    },
    executable: true,
    title: "Conservative decisions emit only permitted BUY and recovery SELL intents",
    category: "strategy-decisions",
    priority: "P0",
    description: "Evaluate entry, trailing, active-position, investment-cap, and safety gates using the real Conservative policy.",
    tags: ["decision", "buy", "sell", "safety"],
    preconditions: [
      "A normalized market, Conservative pair configuration, current market data, and exchange filters are available.",
      "Portfolio, active orders, and account commitments are authoritative for the evaluated market.",
    ],
    initialState: {
      portfolio: "empty or holding a partially recovered position",
      activeOrders: "none or acknowledged strategy-owned orders",
      marketData: "fresh",
    },
    inputEvents: [
      {
        type: "MARKET_SNAPSHOT",
        sequence: 1,
      },
      {
        type: "STRATEGY_EVALUATION",
        sequence: 2,
      },
    ],
    then: {
      initialBuy: {
        side: "BUY",
        price: "0.099",
        quantity: "100",
        reason: "INITIAL_BUY",
      },
      activeBuyDecision: {
        action: "NO_ACTION",
        actions: [],
      },
      investmentCapDecision: {
        action: "NO_ACTION",
        actions: [],
      },
      recoverySell: {
        side: "SELL",
        purpose: "RECOVERY_SELL",
        price: "0.102",
        quantity: "99",
        reason: "RECOVER_INVESTED_CAPITAL_AND_MIN_PROFIT",
      },
      trailingBuy: {
        belowThreshold: {
          shouldReplace: false,
          adjustmentThreshold: "100.05",
        },
        atThreshold: {
          shouldReplace: true,
          adjustmentThreshold: "100.05",
        },
      },
      safetyGate: {
        allowed: false,
        reason: "OPERATOR_MARKET_PAUSED",
      },
      emptyPortfolioPositionCount: 0,
      recoveryPositionQuantity: "100",
    },
    expectedState: {
      strategy: "returns a domain decision without mutating authoritative accounting state",
      portfolio: "unchanged by evaluation alone",
    },
    expectedOrders: [
      {
        side: "BUY",
        purpose: "STANDING_BUY",
        condition: "all entry and account gates pass",
      },
      {
        side: "SELL",
        purpose: "RECOVERY_SELL",
        condition: "a recovery position has executable sellable inventory",
      },
    ],
    expectedSideEffects: {
      duplicateOrForbiddenIntent: false,
      brokerSubmissionDuringPureEvaluation: false,
    },
    invariants: [
      "An active BUY or safety gate prevents an unsafe additional BUY.",
      "A recovery SELL decision is derived from the authoritative position basis and current filters.",
      "Evaluation does not mutate Portfolio, Position, or RecoveryLedger.",
    ],
    relatedRequirements: ["CON-SPEC-3.1", "CON-SPEC-3.2", "CON-SPEC-3.7", "CON-SPEC-8.1"],
    relatedCriticalBehaviors: ["STRATEGY_BUY_SELL_SAFETY_GATES"],
    relatedSourceFiles: [
      "src/strategies/coin-grabber/conservative/domain/strategy.js",
      "src/strategies/coin-grabber/conservative/domain/trailing-buy-repricing.js",
      "src/shared/application/create-submission-gate.js",
    ],
    relatedExistingTests: [
      {
        path: "test/scenarios/conservative/production-policy-executors.scenario.test.js",
        name: "CON-DECISION-001 executes permitted BUY, blocked duplicate BUY, and recovery SELL decisions through the production policy",
        kind: "normal",
      },
    ],
    coverageStatus: "TEST-MAPPED",
    coverageReason: "The canonical executor covers initial BUY, active-order suppression, investment cap, trailing threshold, recovery SELL and final operator submission gate through production functions.",
  })
