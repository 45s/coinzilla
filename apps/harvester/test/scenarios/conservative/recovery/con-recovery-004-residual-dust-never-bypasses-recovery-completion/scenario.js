import { defineScenario } from "../../../shared/define-scenario.js"
import { CONSERVATIVE_SCENARIO_DEFAULTS } from "../../registry/defaults.js"

export const scenario = defineScenario({
    ...CONSERVATIVE_SCENARIO_DEFAULTS,
      id: "CON-RECOVERY-004",
      inputSchema: {
      type: "object",
      required: ["caseId"],
      additionalProperties: false,
      properties: {
        caseId: {
          type: "string",
      pattern: "^(?:sellable-residual|zero-notional|non-terminal-sell|below-minimum-profit|price-filter-blocked)$",
        },
      },
    },
      input: {
      caseId: "sellable-residual",
    },
      execution: {
      executorId: "conservative.recovery-dust.completion-gates",
    },
      executable: true,
      title: "Residual dust never bypasses recovery completion gates or hides sellable inventory",
      category: "recovery-lifecycle",
      priority: "P0",
      description: "Prove that sellable residuals, malformed dust evidence, non-terminal SELLs, insufficient profit and price-filter blocks cannot be accepted as completed dust.",
      tags: ["recovery", "completion-gates", "dust", "fail-closed", "sell-through"],
      preconditions: [
      "The domain evaluator receives the exact active quantity, keepQuantity, full cost basis and confirmed net proceeds.",
      "Any supplied inventory disposition is explicit evidence from the validated same-market filter evaluation.",
    ],
      initialState: {
      activeQuantity: "1.04",
      keepQuantity: "1",
      realizedNetProfit: "0.01",
      residualQuantity: "0.04",
    },
      inputEvents: [
      {
        type: "EVALUATE_WITHOUT_DUST_EVIDENCE",
      sequence: 1,
      },
      {
        type: "EVALUATE_WITH_INVALID_MIN_NOTIONAL_EVIDENCE",
      sequence: 2,
      },
      {
        type: "EVALUATE_WITH_NON_TERMINAL_SELL",
      sequence: 3,
      },
      {
        type: "EVALUATE_BELOW_MINIMUM_PROFIT",
      sequence: 4,
      },
      {
        type: "EVALUATE_WITH_PRICE_FILTER_BLOCK",
      sequence: 5,
      },
    ],
      expectedState: {
      sellableResidual: "cycle remains unresolved and requires sell-through",
      invalidDustEvidence: "completion rejected with INVALID_EXCHANGE_CONSTRAINED_DUST_EVIDENCE and pause",
      nonTerminalSell: "completion rejected with RECOVERY_SELL_NOT_FULLY_FILLED",
      insufficientProfit: "completion rejected with RECOVERY_SELL_FAILED_MIN_PROFIT and pause",
      priceFilterBlock: "not normalized as dust and cannot authorize completion",
    },
      expectedOrders: [],
      expectedAccounting: {
      freeQuantityOnRejectedCompletion: "0",
      retainedInventoryTransfer: "none",
    },
      expectedSideEffects: {
      prematureCycleCompletion: false,
      invalidDustTransfer: false,
      priceFilterFailureReclassifiedAsDust: false,
    },
      invariants: [
      "An ordinary sellable residual above keepQuantity must continue sell-through.",
      "Zero evaluated notional is not valid MIN_NOTIONAL evidence.",
      "Dust cannot bypass a terminal FILLED recovery SELL requirement.",
      "Dust cannot bypass the configured minimum realized-profit requirement.",
      "A price-filter block is not one of the supported dust reasons.",
      "Rejected completion never transfers keepQuantity or residual inventory into free retained quantity.",
    ],
      relatedRequirements: ["CON-SPEC-4.8", "CON-SPEC-6.1"],
      relatedCriticalBehaviors: [],
      relatedSourceFiles: ["src/strategies/coin-grabber/conservative/domain/recovery-completion.js"],
      relatedExistingTests: [
      {
        path: "test/scenarios/conservative/recovery/recovery-dust.scenario.test.js",
      name: "CON-RECOVERY-004-A: sellable residual above keepQuantity is not classified as dust",
      },
      {
        path: "test/scenarios/conservative/recovery/recovery-dust.scenario.test.js",
      name: "CON-RECOVERY-004-B: zero evaluated notional fails closed instead of authorizing MIN_NOTIONAL dust",
      },
      {
        path: "test/scenarios/conservative/recovery/recovery-dust.scenario.test.js",
      name: "CON-RECOVERY-004-C: dust cannot bypass the terminal FILLED recovery SELL requirement",
      },
      {
        path: "test/scenarios/conservative/recovery/recovery-dust.scenario.test.js",
      name: "CON-RECOVERY-004-D: dust cannot bypass the configured minimum realized-profit requirement",
      },
      {
        path: "test/scenarios/conservative/recovery/recovery-dust.scenario.test.js",
      name: "CON-RECOVERY-004-E: a price-filter block is never reclassified as exchange-constrained dust",
      },
    ],
      coverageStatus: "TEST-MAPPED",
      coverageReason: "Named negative-path scenarios cover the principal completion gates and non-dust outcomes; assertion review and exact-head execution are pending.",
  })
