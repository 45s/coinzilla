import { createScenarioRunnerHost } from "../../../src/infrastructure/http/create-scenario-runner-host.js"
import {
  createNodeGuardedSimulationLauncher,
} from "../../../src/infrastructure/scenario-runner/create-node-guarded-simulation-launcher.js"
import {
  createProcessScenarioAdapter,
} from "../../../src/infrastructure/scenario-runner/create-process-scenario-adapter.js"
import { SCENARIO_WORKER_ADAPTERS } from "./worker-adapters.js"
import { getScenarioRunnerStrategyRegistrations } from "./scenario-runner-strategy-registrations.js"
import { createScenarioGraphExecutionPayload } from "./create-scenario-graph-execution-payload.js"

export function createHsrHost() {
  const strategyRegistrations = getScenarioRunnerStrategyRegistrations()
  const spawnSandboxedWorker = createNodeGuardedSimulationLauncher()
  const adapters = SCENARIO_WORKER_ADAPTERS.map(({ strategyId }) =>
    createProcessScenarioAdapter({
      strategyId,
      spawnSandboxedWorker,
    }))
  return createScenarioRunnerHost({
    adapters,
    strategyRegistrations,
  })
}

export { createScenarioGraphExecutionPayload } from "./create-scenario-graph-execution-payload.js"


export async function executeWithHsr({ strategyId, scenario, input, execution }) {
  const host = createHsrHost()
  try {
    const graphExecution = execution ?? createScenarioGraphExecutionPayload({ scenario })
    const accepted = host.runner.submit({
      strategyId,
      scenarioId: scenario.id,
      input: input ?? scenario.defaultInput ?? scenario.input ?? {},
      ...(graphExecution === undefined ? {} : { execution: graphExecution }),
    })
    const result = await host.runner.waitForRun(accepted.runId)
    if (result.status !== "Completed") {
      throw new Error(
        `HSR run ${accepted.runId} did not complete: ${JSON.stringify({
          status: result.status,
          diagnostics: result.diagnostics,
          trace: result.trace,
          output: result.output,
        })}`,
      )
    }
    return result
  } finally {
    await host.runner.close()
  }
}
