import { defineScenario } from "../../../shared/define-scenario.js"
import { CONSERVATIVE_SCENARIO_DEFAULTS } from "../../registry/defaults.js"

export const scenario = defineScenario({
    ...CONSERVATIVE_SCENARIO_DEFAULTS,
      id: "CON-RECOVERY-003",
      inputSchema: {
      type: "object",
      required: ["caseId"],
      additionalProperties: false,
      properties: {
        caseId: {
          type: "string",
      pattern: "^(?:minimum-quantity|minimum-notional)$",
        },
      },
    },
      input: {
      caseId: "minimum-quantity",
    },
      execution: {
      executorId: "conservative.recovery-dust.minimum-constraints",
    },
      executable: true,
      title: "Minimum-quantity and minimum-notional dust require distinct matching filter evidence",
      category: "precision-exchange-filters",
      priority: "P0",
      description: "Prove that MIN_QUANTITY and MIN_NOTIONAL are distinct residual classifications with their own positive, reason-specific evaluated evidence.",
      tags: ["recovery", "dust", "minimum-quantity", "minimum-notional", "exchange-filters"],
      preconditions: [
      "The recovery SELL is terminal FILLED and fully reconciled.",
      "The full accumulated cost basis is recovered with at least the configured minimum realized profit.",
      "The residual amount exactly equals activeQuantity minus keepQuantity.",
      "The current market filter evidence is validated before completion evaluation.",
    ],
      initialState: {
      activeQuantity: "1.04",
      keepQuantity: "1",
      residualQuantity: "0.04",
      minimumQuantityCase: {
        minimumQuantity: "0.05",
      evaluatedQuantity: "0.04",
      },
      minimumNotionalCase: {
        minimumQuantity: "0.01",
      minimumNotional: "5",
      evaluatedQuantity: "0.04",
      evaluatedNotional: "0.004",
      },
    },
      inputEvents: [
      {
        type: "EVALUATE_MIN_QUANTITY_RESIDUAL",
      sequence: 1,
      },
      {
        type: "EVALUATE_MIN_NOTIONAL_RESIDUAL",
      sequence: 2,
      },
    ],
      expectedState: {
      minQuantity: "eligible only when evaluatedQuantity is below the positive minimumQuantity",
      minNotional: "eligible only when quantity meets minimumQuantity and positive evaluatedNotional is below positive minimumNotional",
      retainedInventory: "1.04 in either valid case",
    },
      expectedOrders: [],
      expectedAccounting: {
      residualQuantity: "0.04",
      configuredKeepQuantity: "1",
      totalFreeQuantity: "1.04",
    },
      expectedSideEffects: {
      filterReasonsInterchanged: false,
      residualDiscarded: false,
      invalidFilterEvidenceAccepted: false,
    },
      invariants: [
      "MIN_QUANTITY evidence must prove the evaluated candidate is below the positive minimum quantity.",
      "MIN_NOTIONAL evidence must prove the evaluated quantity meets its minimum and evaluated notional is positive but below its minimum.",
      "The exact physical residual is retained above keepQuantity only after matching reason-specific evidence.",
      "A residual cannot be relabeled with a different filter reason to make completion eligible.",
    ],
      relatedRequirements: ["CON-SPEC-4.2", "CON-SPEC-4.8", "CON-SPEC-6.1"],
      relatedCriticalBehaviors: [],
      relatedSourceFiles: ["src/strategies/coin-grabber/conservative/domain/recovery-completion.js"],
      relatedExistingTests: [
      {
        path: "test/scenarios/conservative/recovery/recovery-dust.scenario.test.js",
      name: "CON-RECOVERY-003-A: a residual below minimum quantity is retained only with matching MIN_QUANTITY evidence",
      },
      {
        path: "test/scenarios/conservative/recovery/recovery-dust.scenario.test.js",
      name: "CON-RECOVERY-003-B: a quantity-valid residual below minimum notional is retained only with positive evaluated notional",
      },
    ],
      coverageStatus: "TEST-MAPPED",
      coverageReason: "Dedicated domain cases map both reason-specific evidence contracts; assertion review and exact-head execution are pending.",
  })
