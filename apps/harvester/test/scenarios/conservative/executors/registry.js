import { createScenarioExecutorRegistry } from "../../shared/execution-contract.js"
import { executeAdaRecoveryProfitScenario } from "../sell/ada-recovery-scenario.js"
import { executeAdaFullRecoveryCycleScenario } from "../sell/ada-full-cycle-scenario.js"
import { executeRecoveryDustScenario } from "./recovery-dust.js"
import { executeConservativeRunnerScenario } from "./filter-lifecycle.js"

export const CONSERVATIVE_SCENARIO_EXECUTORS = createScenarioExecutorRegistry({
  bindings: [
    {
      executorId: "conservative.recovery-dust",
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
      executorId: "conservative.filter-lifecycle",
      execute: ({ definition, runId, signal }) => executeConservativeRunnerScenario({
        runId,
        scenarioId: definition.id,
        signal,
      }),
    },
  ],
})
