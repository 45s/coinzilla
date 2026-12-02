import {
  executeConservativeBalanceScenario,
  executeConservativeConfigurationScenario,
  executeConservativeErrorScenario,
  executeConservativeFeeScenario,
  executeConservativeFillScenario,
  executeConservativeMarketScenario,
  executeConservativeRuntimeScenario,
  executeConservativeBuyScenario,
  executeConservativeEventScenario,
  executeConservativeSafetyScenario,
  executeConservativePersistenceScenario,
  executeConservativePreExistingBuyRecoveryScenario,
  executeConservativeSessionIsolationScenario,
  executeConservativeSubmissionPersistenceScenario,
} from "./production-contracts.js"
import { createScenarioExecutorRegistry } from "../../shared/execution-contract.js"
import { executeAdaRecoveryProfitScenario } from "../sell/ada-recovery-scenario.js"
import { executeAdaFullRecoveryCycleScenario } from "./ada-full-cycle.js"
import { executeRecoveryDustScenario } from "./recovery-dust.js"
import { executeConservativeAccountingScenario } from "./accounting.js"
import { executeConservativeRunnerScenario } from "./filter-lifecycle.js"
import {
  executeConservativeDecisionScenario,
  executeConservativeFilterScenario,
} from "./production-policy.js"

export const CONSERVATIVE_SCENARIO_EXECUTORS = createScenarioExecutorRegistry({
  bindings: [
    {
      executorId: "conservative.accounting-reconciliation",
      execute: executeConservativeAccountingScenario,
    },
    {
      executorId: "conservative.strategy-decisions",
      execute: executeConservativeDecisionScenario,
    },
    {
      executorId: "conservative.exchange-filters",
      execute: executeConservativeFilterScenario,
    },
    {
      executorId: "conservative.recovery-dust.quantity-step",
      execute: executeRecoveryDustScenario,
    },
    {
      executorId: "conservative.recovery-dust.minimum-constraints",
      execute: executeRecoveryDustScenario,
    },
    {
      executorId: "conservative.recovery-dust.completion-gates",
      execute: executeRecoveryDustScenario,
    },
    {
      executorId: "conservative.ada-full-cycle",
      execute: executeAdaFullRecoveryCycleScenario,
    },
    {
      executorId: "conservative.ada-recovery",
      execute: ({ definition, runId, input, signal }) => executeAdaRecoveryProfitScenario({
        runId,
        scenarioId: definition.id,
        caseId: input.caseId,
        signal,
      }),
    },
    {
      executorId: "conservative.account-balance",
      execute: executeConservativeBalanceScenario,
    },
    {
      executorId: "conservative.configuration-validation",
      execute: executeConservativeConfigurationScenario,
    },
    {
      executorId: "conservative.exchange-failure-policy",
      execute: executeConservativeErrorScenario,
    },
    {
      executorId: "conservative.commission-accounting",
      execute: executeConservativeFeeScenario,
    },
    {
      executorId: "conservative.partial-fill-accounting",
      execute: executeConservativeFillScenario,
    },
    {
      executorId: "conservative.market-freshness",
      execute: executeConservativeMarketScenario,
    },
    {
      executorId: "conservative.runtime-readiness",
      execute: executeConservativeRuntimeScenario,
    },
    {
      executorId: "conservative.buy-cycle-admission",
      execute: executeConservativeBuyScenario,
    },
    {
      executorId: "conservative.order-event-ordering",
      execute: executeConservativeEventScenario,
    },
    {
      executorId: "conservative.account-safety-admission",
      execute: executeConservativeSafetyScenario,
    },
    {
      executorId: "conservative.durable-submission-intent",
      execute: executeConservativeSubmissionPersistenceScenario,
    },
    {
      executorId: "conservative.offline-persistence-boundary",
      execute: executeConservativePersistenceScenario,
    },
    {
      executorId: "conservative.pre-existing-buy-recovery",
      execute: executeConservativePreExistingBuyRecoveryScenario,
    },
    {
      executorId: "conservative.session-isolation",
      execute: executeConservativeSessionIsolationScenario,
    },
    {
      executorId: "conservative.filter-lifecycle",
      execute: ({ definition, runId, signal }) => executeConservativeRunnerScenario({
        runId,
        scenarioId: definition.id,
        signal,
      }),
    },
  ],
})
