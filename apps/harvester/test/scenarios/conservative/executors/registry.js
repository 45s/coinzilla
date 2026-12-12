import { createScenarioExecutorRegistry } from "../../shared/execution-contract.js"

function createLazyExecutor({ modulePath, exportName, mapInput = (input) => input }) {
  return async (input = {}) => {
    const executorModule = await import(modulePath)
    return executorModule[exportName](mapInput(input))
  }
}

export const CONSERVATIVE_SCENARIO_EXECUTORS = createScenarioExecutorRegistry({
  bindings: [
    {
      executorId: "conservative.accounting-reconciliation",
      execute: createLazyExecutor({
        modulePath: "./accounting.js",
        exportName: "executeConservativeAccountingScenario",
      }),
    },
    {
      executorId: "conservative.strategy-decisions",
      execute: createLazyExecutor({
        modulePath: "./production-policy.js",
        exportName: "executeConservativeDecisionScenario",
      }),
    },
    {
      executorId: "conservative.exchange-filters",
      execute: createLazyExecutor({
        modulePath: "./production-policy.js",
        exportName: "executeConservativeFilterScenario",
      }),
    },
    {
      executorId: "conservative.recovery-dust.quantity-step",
      execute: createLazyExecutor({
        modulePath: "./recovery-dust.js",
        exportName: "executeRecoveryDustScenario",
      }),
    },
    {
      executorId: "conservative.recovery-dust.minimum-constraints",
      execute: createLazyExecutor({
        modulePath: "./recovery-dust.js",
        exportName: "executeRecoveryDustScenario",
      }),
    },
    {
      executorId: "conservative.recovery-dust.completion-gates",
      execute: createLazyExecutor({
        modulePath: "./recovery-dust.js",
        exportName: "executeRecoveryDustScenario",
      }),
    },
    {
      executorId: "conservative.ada-full-cycle",
      execute: createLazyExecutor({
        modulePath: "./ada-full-cycle.js",
        exportName: "executeAdaFullRecoveryCycleScenario",
      }),
    },
    {
      executorId: "conservative.ada-recovery",
      execute: createLazyExecutor({
        modulePath: "../sell/ada-recovery-scenario.js",
        exportName: "executeAdaRecoveryProfitScenario",
        mapInput: ({ definition, runId, input, signal }) => ({
          runId,
          scenarioId: definition.id,
          caseId: input.caseId,
          signal,
        }),
      }),
    },
    {
      executorId: "conservative.account-balance",
      execute: createLazyExecutor({
        modulePath: "./production-contracts.js",
        exportName: "executeConservativeBalanceScenario",
      }),
    },
    {
      executorId: "conservative.configuration-validation",
      execute: createLazyExecutor({
        modulePath: "./production-contracts.js",
        exportName: "executeConservativeConfigurationScenario",
      }),
    },
    {
      executorId: "conservative.exchange-failure-policy",
      execute: createLazyExecutor({
        modulePath: "./production-contracts.js",
        exportName: "executeConservativeErrorScenario",
      }),
    },
    {
      executorId: "conservative.commission-accounting",
      execute: createLazyExecutor({
        modulePath: "./production-contracts.js",
        exportName: "executeConservativeFeeScenario",
      }),
    },
    {
      executorId: "conservative.partial-fill-accounting",
      execute: createLazyExecutor({
        modulePath: "./production-contracts.js",
        exportName: "executeConservativeFillScenario",
      }),
    },
    {
      executorId: "conservative.market-freshness",
      execute: createLazyExecutor({
        modulePath: "./production-contracts.js",
        exportName: "executeConservativeMarketScenario",
      }),
    },
    {
      executorId: "conservative.runtime-readiness",
      execute: createLazyExecutor({
        modulePath: "./production-contracts.js",
        exportName: "executeConservativeRuntimeScenario",
      }),
    },
    {
      executorId: "conservative.buy-cycle-admission",
      execute: createLazyExecutor({
        modulePath: "./production-contracts.js",
        exportName: "executeConservativeBuyScenario",
      }),
    },
    {
      executorId: "conservative.order-event-ordering",
      execute: createLazyExecutor({
        modulePath: "./production-contracts.js",
        exportName: "executeConservativeEventScenario",
      }),
    },
    {
      executorId: "conservative.account-safety-admission",
      execute: createLazyExecutor({
        modulePath: "./production-contracts.js",
        exportName: "executeConservativeSafetyScenario",
      }),
    },
    {
      executorId: "conservative.durable-submission-intent",
      execute: createLazyExecutor({
        modulePath: "./production-contracts.js",
        exportName: "executeConservativeSubmissionPersistenceScenario",
      }),
    },
    {
      executorId: "conservative.offline-persistence-boundary",
      execute: createLazyExecutor({
        modulePath: "./production-contracts.js",
        exportName: "executeConservativePersistenceScenario",
      }),
    },
    {
      executorId: "conservative.offline-persistence-candidate",
      execute: createLazyExecutor({
        modulePath: "./production-contracts.js",
        exportName: "executeConservativePersistenceScenario",
      }),
    },
    {
      executorId: "conservative.pre-existing-buy-recovery",
      execute: createLazyExecutor({
        modulePath: "./production-contracts.js",
        exportName: "executeConservativePreExistingBuyRecoveryScenario",
      }),
    },
    {
      executorId: "conservative.session-isolation",
      execute: createLazyExecutor({
        modulePath: "./production-contracts.js",
        exportName: "executeConservativeSessionIsolationScenario",
      }),
    },
    {
      executorId: "conservative.filter-lifecycle",
      execute: createLazyExecutor({
        modulePath: "./filter-lifecycle.js",
        exportName: "executeConservativeRunnerScenario",
        mapInput: ({ definition, runId, signal }) => ({
          runId,
          scenarioId: definition.id,
          signal,
        }),
      }),
    },
  ],
})
