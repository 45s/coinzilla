import { isDeepStrictEqual } from "node:util"
import { calculateRecoverySellerProfitability } from "../../../../src/domain/strategies/recovery-seller/calculate-profitability.js"
import { createScenarioExecutorRegistry } from "../../shared/execution-contract.js"
import { executeRecoverySellerRuntimeScenario } from "../runtime-scenario.js"
import { executeAuthorizationCustodyScenario } from "./authorization-custody.js"
import { executeStopAdmissionScenario } from "./stop-admission.js"
import { executeMixedSellPlanningScenario } from "./mixed-sell-planning.js"
import { executeMixedSellFillAccountingScenario } from "./mixed-sell-fill-accounting.js"
import { executeBuyAccountingScenario } from "./buy-accounting.js"
import { executeProductionBuyFillScenario } from "./production-buy-fill.js"
import { executeSharedMarketVolatilityScenario } from "./shared-market-volatility.js"
import { executeSharedAccountQuoteReservationScenario } from "./shared-account-quote-reservation.js"
import { executeProductionSimpleCycleScenario } from "./production-simple-cycle.js"

function createAssertion({ name, actual, expected }) {
  return Object.freeze({
    name,
    passed: isDeepStrictEqual(actual, expected),
    actual,
    expected,
  })
}

async function executeProfitabilityScenario({ definition, runId, input, signal }) {
  if (signal?.aborted) {
    throw new Error("Scenario worker was cancelled")
  }
  const actual = calculateRecoverySellerProfitability(input)
  if (signal?.aborted) {
    throw new Error("Scenario worker was cancelled")
  }
  const expected = definition.then
  const assertion = createAssertion({
    name: "independent profitability gates match the canonical scenario outcome",
    actual,
    expected,
  })
  return Object.freeze({
    runId,
    strategyId: "RS",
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
        label: "Recovery Seller profitability calculation",
        source: "calculateRecoverySellerProfitability",
        inputs: input,
        outputs: actual,
      }),
      Object.freeze({
        id: "assertion-1",
        kind: "assertion",
        label: assertion.name,
        outputs: assertion,
      }),
    ]),
    diagnostics: Object.freeze([]),
    source: "production-domain-function",
  })
}

export const RECOVERY_SELLER_SCENARIO_EXECUTORS = createScenarioExecutorRegistry({
  bindings: [
    {
      executorId: "recovery-seller.authorization-custody",
      execute: executeAuthorizationCustodyScenario,
    },
    {
      executorId: "recovery-seller.stop-admission",
      execute: executeStopAdmissionScenario,
    },
    {
      executorId: "recovery-seller.mixed-sell-planning",
      execute: executeMixedSellPlanningScenario,
    },
    {
      executorId: "recovery-seller.mixed-sell-fill-accounting",
      execute: executeMixedSellFillAccountingScenario,
    },
    {
      executorId: "recovery-seller.buy-accounting",
      execute: executeBuyAccountingScenario,
    },
    {
      executorId: "recovery-seller.production-buy-fill",
      execute: executeProductionBuyFillScenario,
    },
    {
      executorId: "recovery-seller.shared-market-volatility",
      execute: executeSharedMarketVolatilityScenario,
    },
    {
      executorId: "recovery-seller.shared-account-quote-reservation",
      execute: executeSharedAccountQuoteReservationScenario,
    },
    {
      executorId: "recovery-seller.profitability",
      execute: executeProfitabilityScenario,
    },
    {
      executorId: "recovery-seller.production-simple-cycle",
      execute: executeProductionSimpleCycleScenario,
    },
    {
      executorId: "recovery-seller.production-runtime",
      execute: ({ definition, runId, input, signal }) => executeRecoverySellerRuntimeScenario({
        runId,
        scenarioId: definition.id,
        input,
        signal,
      }),
    },
  ],
})
