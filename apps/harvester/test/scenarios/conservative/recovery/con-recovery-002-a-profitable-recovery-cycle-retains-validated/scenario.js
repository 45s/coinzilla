import { defineScenario } from "../../../shared/define-scenario.js"
import { CONSERVATIVE_SCENARIO_DEFAULTS } from "../../registry/defaults.js"

export const scenario = defineScenario({
    ...CONSERVATIVE_SCENARIO_DEFAULTS,
      id: "CON-RECOVERY-002",
      inputSchema: {
      type: "object",
      required: ["caseId"],
      additionalProperties: false,
      properties: {
        caseId: {
          type: "string",
      pattern: "^(?:zro-quantity-step|positive-sub-step)$",
        },
      },
    },
      input: {
      caseId: "zro-quantity-step",
    },
      execution: {
      executorId: "conservative.recovery-dust.quantity-step",
    },
      executable: true,
      title: "A profitable recovery cycle retains validated quantity-step dust as bonus inventory",
      category: "recovery-lifecycle",
      priority: "P0",
      description: "Prove the incident-shaped ZRO residual and a positive fee-adjusted sub-step candidate are retained only after a profitable, fully reconciled recovery SELL.",
      tags: ["recovery", "completion", "dust", "quantity-increment", "retained-inventory"],
      preconditions: [
      "The recovery SELL is terminal FILLED and its complete canonical execution history is reconciled.",
      "The full accumulated BUY cost and actual net SELL proceeds satisfy the configured minimum realized profit.",
      "A validated same-market exchange-filter evaluation proves the exact residual above keepQuantity cannot produce one executable quantity step.",
    ],
      initialState: {
      position: {
        activeQuantity: "0.015",
      keepQuantity: "0.01",
      spent: "5.405",
      },
      recoveryLedger: {
        netSellProceeds: "5.41779678",
      realizedNetProfit: "0.01279678",
      },
      exchangeFilters: {
        quantityStepSize: "0.01",
      evaluatedQuantity: "0",
      evaluatedPrice: "1.089",
      evaluatedNotional: "0.005445",
      },
    },
      inputEvents: [
      {
        type: "RECOVERY_SELL_FILLED_AND_RECONCILED",
      sequence: 1,
      },
      {
        type: "CLASSIFY_EXACT_RESIDUAL_AS_QUANTITY_INCREMENT_DUST",
      sequence: 2,
      },
      {
        type: "EVALUATE_RECOVERY_COMPLETION",
      sequence: 3,
      },
    ],
      expectedState: {
      completion: "eligible exactly once after the FILLED and profit gates pass",
      retainedInventory: "0.015 total: 0.01 configured keepQuantity plus 0.005 validated dust bonus",
      nextCycle: "the retained 0.015 is excluded from future recovery-sellable inventory",
    },
      expectedOrders: [],
      expectedAccounting: {
      realizedNetProfit: "0.01279678",
      configuredKeepQuantity: "0.01",
      retainedDustQuantity: "0.005",
      totalFreeQuantity: "0.015",
      residualDisposition: "EXCHANGE_CONSTRAINED_DUST / QUANTITY_INCREMENT",
    },
      expectedSideEffects: {
      futileResidualSell: false,
      dustDiscarded: false,
      dustReusedAsFutureRecoveryInventory: false,
      marketPausedAfterValidCompletion: false,
    },
      invariants: [
      "Only the exact active quantity above keepQuantity may be classified as dust.",
      "A positive fee-adjusted candidate below one quantity step is valid quantity-increment dust.",
      "Validated dust is retained as a bonus; it is neither sold nor discarded.",
      "Retained dust is excluded from later recovery inventory and SELL targets.",
      "Dust classification cannot bypass terminal SELL reconciliation or minimum realized profit.",
    ],
      relatedRequirements: ["CON-SPEC-4.2", "CON-SPEC-4.8", "CON-SPEC-6.1"],
      relatedCriticalBehaviors: [],
      relatedSourceFiles: ["src/strategies/coin-grabber/conservative/domain/recovery-completion.js"],
      relatedExistingTests: [
      {
        path: "test/scenarios/conservative/recovery/recovery-dust.scenario.test.js",
      name: "CON-RECOVERY-002-A: the actual ZRO 0.005 remainder is retained above 0.01 keepQuantity when a 0.01 step makes it unsellable",
      },
      {
        path: "test/scenarios/conservative/recovery/recovery-dust.scenario.test.js",
      name: "CON-RECOVERY-002-B: a positive fee-adjusted candidate below one quantity step is valid QUANTITY_INCREMENT dust",
      },
    ],
      coverageStatus: "TEST-MAPPED",
      coverageReason: "Dedicated exact-decimal domain scenarios map the production recovery-completion policy; assertion review and exact-head execution are pending.",
  })
