import { isDeepStrictEqual } from "node:util"
import { createScenarioExecutorRegistry } from "../../shared/execution-contract.js"
import { evaluateLegacyPositionReducerSellDecision } from "../../../../src/strategies/legacy-position-reducer/domain/evaluate-sell-decision.js"
import {
  createLegacyPositionReducerHarvesterOptions,
  executeLegacyPositionReducerHarvesterRuntimeScenario,
  executeLegacyPositionReducerHarvesterNoActionRuntimeScenario,
  applyLegacyPositionReducerProductionGraphEvent,
  captureLegacyPositionReducerProductionGraphEvidence,
  evaluateLegacyPositionReducerProductionGraphGuard,
} from "./production-harvester-runtime.js"

function createLazyExecutor({ modulePath, exportName, mapInput = (input) => input }) {
  return async (input = {}) => {
    const executorModule = await import(modulePath)
    return executorModule[exportName](mapInput(input))
  }
}


function projectSellDecisionResult(result) {
  return Object.freeze({
    stopState: result.stopState.status,
    decision: result.decision ?? null,
    orderIntent: result.orderIntent ?? null,
  })
}

function evaluateSellDecisionInput(input) {
  return projectSellDecisionResult(
    evaluateLegacyPositionReducerSellDecision(input),
  )
}

function createSellDecisionAssertion({
    actual,
    expected,
  }) {
  return Object.freeze({
    name: "production SELL decision, fee reserve and exchange readiness match the canonical scenario oracle",
    passed: isDeepStrictEqual(actual, expected),
    actual,
    expected,
  })
}

function createSellDecisionTrace({
      definition,
      actual,
      assertion,
    }) {
  return Object.freeze([
    Object.freeze({
      id: "input-1",
      kind: "input",
      label: "Canonical production SELL policy inputs",
      inputs: definition.given,
    }),
    Object.freeze({
      id: "decision-1",
      kind: "production-domain-function",
      label: "Legacy Position Reducer SELL decision",
      source: "evaluateLegacyPositionReducerSellDecision",
      inputs: definition.given,
      outputs: actual,
    }),
    Object.freeze({
      id: "assertions-1",
      kind: "assertion",
      label: "Compare production SELL decision with the independent scenario oracle",
      source: "scenario-assertions",
      outputs: [assertion],
    }),
  ])
}

async function executeSellDecisionScenario({
  definition,
  runId,
  signal,
}) {
  if (signal?.aborted) {
    throw new Error("Scenario worker was cancelled")
  }
  const { sellDecisionCases } = definition.given
  const sellDecisionInputs = sellDecisionCases ?? [definition.given.sellDecisionInput]
  const evaluatedCases = sellDecisionInputs.map(evaluateSellDecisionInput)
  const actual = sellDecisionCases
    ? Object.freeze({
      cases: Object.freeze(evaluatedCases),
    })
    : evaluatedCases[0]
  if (signal?.aborted) {
    throw new Error("Scenario worker was cancelled")
  }
  const expected = definition.then
  const assertion = createSellDecisionAssertion({
    actual,
    expected,
  })
  return Object.freeze({
    runId,
    strategyId: "legacy-position-reducer",
    scenarioId: definition.id,
    scenarioName: definition.name,
    input: definition.given,
    output: actual,
    expected,
    assertions: Object.freeze([assertion]),
    passed: assertion.passed,
    trace: createSellDecisionTrace({
      definition,
      actual,
      assertion,
    }),
    diagnostics: Object.freeze([]),
    source: "production-domain-function",
  })
}

async function executeProfitabilityScenario({
  definition,
  runId,
  input,
  signal,
}) {
  if (signal?.aborted) {
    throw new Error("Scenario worker was cancelled")
  }
  const { calculateLegacyPositionReducerProfitability } = await import(
    "../../../../src/strategies/legacy-position-reducer/domain/calculate-profitability.js"
  )
  const actual = calculateLegacyPositionReducerProfitability(input)
  if (signal?.aborted) {
    throw new Error("Scenario worker was cancelled")
  }
  const expected = definition.then
  const assertion = Object.freeze({
    name: "independent profitability gates match the canonical scenario outcome",
    passed: isDeepStrictEqual(actual, expected),
    actual,
    expected,
  })
  return Object.freeze({
    runId,
    strategyId: "legacy-position-reducer",
    scenarioId: definition.id,
    scenarioName: definition.name,
    input,
    output: actual,
    expected,
    assertions: Object.freeze([assertion]),
    passed: assertion.passed,
    trace: Object.freeze([
      Object.freeze({
        id: "input-1",
        kind: "input",
        label: "Canonical scenario profitability inputs",
        inputs: input,
      }),
      Object.freeze({
        id: "decision-1",
        kind: "production-domain-function",
        label: "Legacy Position Reducer profitability calculation",
        source: "calculateLegacyPositionReducerProfitability",
        inputs: input,
        outputs: actual,
      }),
      Object.freeze({
        id: "assertions-1",
        kind: "assertion",
        label: "Compare production profitability with the independent scenario oracle",
        source: "scenario-assertions",
        outputs: [assertion],
      }),
    ]),
    diagnostics: Object.freeze([]),
    source: "production-domain-function",
  })
}

export const LEGACY_POSITION_REDUCER_SCENARIO_EXECUTORS = createScenarioExecutorRegistry({
  bindings: [
    {
      executorId: "legacy-position-reducer.authorization-custody",
      execute: createLazyExecutor({
        modulePath: "./authorization-custody.js",
        exportName: "executeAuthorizationCustodyScenario",
      }),
    },
    {
      // Historical executor ID retained for existing LPR scenario definitions.
      executorId: "recovery-seller.authorization-custody",
      execute: createLazyExecutor({
        modulePath: "./authorization-custody.js",
        exportName: "executeAuthorizationCustodyScenario",
      }),
    },
    {
      executorId: "legacy-position-reducer.stop-admission",
      execute: createLazyExecutor({
        modulePath: "./stop-admission.js",
        exportName: "executeStopAdmissionScenario",
      }),
    },
    {
      // Historical executor ID retained for existing LPR scenario definitions.
      executorId: "recovery-seller.stop-admission",
      execute: createLazyExecutor({
        modulePath: "./stop-admission.js",
        exportName: "executeStopAdmissionScenario",
      }),
    },
    {
      executorId: "legacy-position-reducer.mixed-sell-planning",
      execute: createLazyExecutor({
        modulePath: "./mixed-sell-planning.js",
        exportName: "executeMixedSellPlanningScenario",
      }),
    },
    {
      // Historical executor ID retained for existing LPR scenario definitions.
      executorId: "recovery-seller.mixed-sell-planning",
      execute: createLazyExecutor({
        modulePath: "./mixed-sell-planning.js",
        exportName: "executeMixedSellPlanningScenario",
      }),
    },
    {
      executorId: "legacy-position-reducer.mixed-sell-fill-accounting",
      execute: createLazyExecutor({
        modulePath: "./mixed-sell-fill-accounting.js",
        exportName: "executeMixedSellFillAccountingScenario",
      }),
    },
    {
      // Historical executor ID retained for existing LPR scenario definitions.
      executorId: "recovery-seller.mixed-sell-fill-accounting",
      execute: createLazyExecutor({
        modulePath: "./mixed-sell-fill-accounting.js",
        exportName: "executeMixedSellFillAccountingScenario",
      }),
    },
    {
      executorId: "legacy-position-reducer.buy-accounting",
      execute: createLazyExecutor({
        modulePath: "./buy-accounting.js",
        exportName: "executeBuyAccountingScenario",
      }),
    },
    {
      // Historical executor ID retained for existing LPR scenario definitions.
      executorId: "recovery-seller.buy-accounting",
      execute: createLazyExecutor({
        modulePath: "./buy-accounting.js",
        exportName: "executeBuyAccountingScenario",
      }),
    },
    {
      executorId: "legacy-position-reducer.production-buy-fill",
      execute: createLazyExecutor({
        modulePath: "./production-buy-fill.js",
        exportName: "executeProductionBuyFillScenario",
      }),
    },
    {
      // Historical executor ID retained for existing LPR scenario definitions.
      executorId: "recovery-seller.production-buy-fill",
      execute: createLazyExecutor({
        modulePath: "./production-buy-fill.js",
        exportName: "executeProductionBuyFillScenario",
      }),
    },
    {
      executorId: "legacy-position-reducer.shared-market-volatility",
      execute: createLazyExecutor({
        modulePath: "./shared-market-volatility.js",
        exportName: "executeSharedMarketVolatilityScenario",
      }),
    },
    {
      // Historical executor ID retained for existing LPR scenario definitions.
      executorId: "recovery-seller.shared-market-volatility",
      execute: createLazyExecutor({
        modulePath: "./shared-market-volatility.js",
        exportName: "executeSharedMarketVolatilityScenario",
      }),
    },
    {
      executorId: "legacy-position-reducer.profitability",
      execute: executeProfitabilityScenario,
    },
    {
      // Historical executor ID retained for existing LPR scenario definitions.
      executorId: "recovery-seller.profitability",
      execute: executeProfitabilityScenario,
    },
    {
      executorId: "legacy-position-reducer.sell-decision",
      execute: executeSellDecisionScenario,
    },
    {
      // Historical executor ID retained for existing LPR scenario definitions.
      executorId: "recovery-seller.sell-decision",
      execute: executeSellDecisionScenario,
    },
    {
      executorId: "legacy-position-reducer.shared-account-quote-reservation",
      execute: createLazyExecutor({
        modulePath: "./shared-account-quote-reservation.js",
        exportName: "executeSharedAccountQuoteReservationScenario",
      }),
    },
    {
      // Historical executor ID retained for existing LPR scenario definitions.
      executorId: "recovery-seller.shared-account-quote-reservation",
      execute: createLazyExecutor({
        modulePath: "./shared-account-quote-reservation.js",
        exportName: "executeSharedAccountQuoteReservationScenario",
      }),
    },

    {
      executorId: "legacy-position-reducer.production-simple-cycle",
      execute: createLazyExecutor({
        modulePath: "./production-simple-cycle.js",
        exportName: "executeProductionSimpleCycleScenario",
      }),
    },
    {
      executorId: "legacy-position-reducer.production-harvester-runtime",
      createHarvesterOptions: createLegacyPositionReducerHarvesterOptions,
      execute: executeLegacyPositionReducerHarvesterRuntimeScenario,
      applyGraphEvent: applyLegacyPositionReducerProductionGraphEvent,
      captureGraphEvidence: captureLegacyPositionReducerProductionGraphEvidence,
      evaluateGraphGuard: evaluateLegacyPositionReducerProductionGraphGuard,
    },
    {
      // Historical executor ID retained for existing LPR scenario definitions.
      executorId: "recovery-seller.production-harvester-runtime",
      createHarvesterOptions: createLegacyPositionReducerHarvesterOptions,
      execute: executeLegacyPositionReducerHarvesterRuntimeScenario,
      applyGraphEvent: applyLegacyPositionReducerProductionGraphEvent,
      captureGraphEvidence: captureLegacyPositionReducerProductionGraphEvidence,
      evaluateGraphGuard: evaluateLegacyPositionReducerProductionGraphGuard,
    },
    {
      executorId: "legacy-position-reducer.unknown-sell-reconciliation",
      execute: createLazyExecutor({
        modulePath: "./unknown-sell-reconciliation.js",
        exportName: "executeUnknownSellReconciliationScenario",
      }),
    },
    {
      // Historical executor ID retained for existing LPR scenario definitions.
      executorId: "recovery-seller.unknown-sell-reconciliation",
      execute: createLazyExecutor({
        modulePath: "./unknown-sell-reconciliation.js",
        exportName: "executeUnknownSellReconciliationScenario",
      }),
    },
    {
      executorId: "legacy-position-reducer.production-runtime-no-action",
      createHarvesterOptions: createLegacyPositionReducerHarvesterOptions,
      execute: executeLegacyPositionReducerHarvesterNoActionRuntimeScenario,
    },
    {
      executorId: "legacy-position-reducer.production-runtime",
      execute: createLazyExecutor({
        modulePath: "../runtime-scenario.js",
        exportName: "executeLegacyPositionReducerRuntimeScenario",
        mapInput: ({ definition, runId, input, signal }) => ({
          runId,
          scenarioId: definition.id,
          input,
          signal,
        }),
      }),
    },
    {
      // Historical executor ID retained for existing LPR scenario definitions.
      executorId: "recovery-seller.production-runtime",
      execute: createLazyExecutor({
        modulePath: "../runtime-scenario.js",
        exportName: "executeLegacyPositionReducerRuntimeScenario",
        mapInput: ({ definition, runId, input, signal }) => ({
          runId,
          scenarioId: definition.id,
          input,
          signal,
        }),
      }),
    },
  ],
})

// Historical export alias retained for integrations; it resolves to the canonical LPR executor registry.
// Compatibility export for published historical executor IDs only; new code must use the canonical LPR registry.
export const RECOVERY_SELLER_SCENARIO_EXECUTORS = LEGACY_POSITION_REDUCER_SCENARIO_EXECUTORS
