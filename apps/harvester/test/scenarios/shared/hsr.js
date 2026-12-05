import { createScenarioRunnerHost } from "../../../src/infrastructure/http/create-scenario-runner-host.js"
import {
  createNodeGuardedSimulationLauncher,
} from "../../../src/infrastructure/scenario-runner/create-node-guarded-simulation-launcher.js"
import {
  createProcessScenarioAdapter,
} from "../../../src/infrastructure/scenario-runner/create-process-scenario-adapter.js"
import { SCENARIO_WORKER_ADAPTERS } from "./worker-adapters.js"
import { getScenarioRunnerStrategyRegistrations } from "./scenario-runner-strategy-registrations.js"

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

export function createScenarioGraphExecutionPayload({ scenario }) {
  if (!scenario?.graph) {
    return undefined
  }
  const transition = scenario.graph.transitions.find((candidate) =>
    candidate.from === scenario.graph.startNodeId)
  if (!transition) {
    throw new TypeError(`Graph scenario "${scenario.id}" has no initial transition for HSR acceptance.`)
  }
  const event = scenario.when?.find((candidate) =>
    candidate.type === transition.eventType)
  if (!event) {
    throw new TypeError(
      `Graph scenario "${scenario.id}" must declare its initial external event in canonical When data.`,
    )
  }
  return {
    mode: "graph",
    replaySequence: [],
    nextStep: {
      transitionId: transition.id,
      event: structuredClone(event),
    },
  }
}

export async function executeWithHsr({ strategyId, scenario, execution }) {
  const host = createHsrHost()
  try {
    const graphExecution = execution ?? createScenarioGraphExecutionPayload({ scenario })
    const accepted = host.runner.submit({
      strategyId,
      scenarioId: scenario.id,
      input: scenario.defaultInput ?? scenario.input ?? {},
      ...(graphExecution === undefined ? {} : { execution: graphExecution }),
    })
    return await host.runner.waitForRun(accepted.runId)
  } finally {
    await host.runner.close()
  }
}
