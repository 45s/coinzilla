import { startHarvester as startProductionHarvester } from "../../../src/bootstrap/start-harvester.js"

function describeScenarioError({ error }) {
  const name = typeof error?.name === "string" ? error.name : "Error"
  const message = typeof error?.message === "string" ? error.message : String(error)
  return `${name}: ${message}`
}

function assertHarvesterOptions({ harvesterOptions }) {
  if (harvesterOptions === undefined) {
    return
  }
  if (harvesterOptions === null ||
      typeof harvesterOptions !== "object" ||
      Array.isArray(harvesterOptions)) {
    throw new TypeError("Harvester scenario options must be an object")
  }
}

function assertScenarioExecutor({ executeScenario }) {
  if (typeof executeScenario !== "function") {
    throw new TypeError("Harvester scenario orchestration requires an executeScenario function")
  }
}

/**
 * Create the lifecycle boundary that runs a canonical scenario inside the
 * production Harvester composition. Scenario-specific setup and assertions
 * remain in the scenario executor; this module owns only startup and cleanup.
 *
 * @param {{startHarvester?: (options: object) => Promise<object>}} options
 * @returns {(request: {harvesterOptions?: object, executeScenario: (context: {harvester: object, scenarioContext?: object}) => Promise<unknown>}) => Promise<unknown>}
 */
export function createHarvesterScenarioOrchestrator({
  startHarvester = startProductionHarvester,
} = {}) {
  if (typeof startHarvester !== "function") {
    throw new TypeError("Harvester scenario orchestration requires startHarvester")
  }

  return async function orchestrateHarvesterScenario({
    harvesterOptions = {},
    executeScenario,
  } = {}) {
    assertHarvesterOptions({ harvesterOptions })
    assertScenarioExecutor({ executeScenario })

    const { scenarioContext, ...startupOptions } = harvesterOptions
    const harvester = await startHarvester(startupOptions)
    if (!harvester || typeof harvester.stop !== "function") {
      throw new TypeError("Production startHarvester() must return a runtime with stop()")
    }

    let result
    let executionError
    try {
      result = await executeScenario({
        harvester,
        scenarioContext,
      })
    } catch (error) {
      executionError = error
    }

    let cleanupError
    try {
      await harvester.stop()
    } catch (error) {
      cleanupError = error
    }

    if (executionError && cleanupError) {
      const executionSummary = describeScenarioError({ error: executionError })
      const cleanupSummary = describeScenarioError({ error: cleanupError })
      throw new AggregateError(
        [executionError, cleanupError],
        `Harvester scenario execution failed and production runtime cleanup was not confirmed. Execution: ${executionSummary}. Cleanup: ${cleanupSummary}.`,
        { cause: executionError },
      )
    }
    if (executionError) {
      throw executionError
    }
    if (cleanupError) {
      throw cleanupError
    }
    return result
  }
}
