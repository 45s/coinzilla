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
  const events = scenario.when
  if (!Array.isArray(events) || events.length === 0) {
    throw new TypeError(`Graph scenario "${scenario.id}" must declare its bounded HSR event path in canonical When data.`)
  }
  let currentNodeId = scenario.graph.startNodeId
  const replaySteps = events.map((event) => {
    const candidates = scenario.graph.transitions.filter((transition) =>
      transition.from === currentNodeId && transition.eventType === event.type)
    if (candidates.length !== 1) {
      throw new TypeError(
        `Graph scenario "${scenario.id}" must declare exactly one HSR transition from "${currentNodeId}" for event "${event.type}".`,
      )
    }
    const [transition] = candidates
    currentNodeId = transition.to
    return {
      transitionId: transition.id,
      event: structuredClone(event),
    }
  })
  return {
    mode: "graph",
    replaySequence: replaySteps.slice(0, -1),
    nextStep: replaySteps.at(-1),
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
