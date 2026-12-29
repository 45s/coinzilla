import { createScenarioExecutorRegistry } from "../../shared/execution-contract.js"

function createLazyExecutor({ modulePath, exportName }) {
  return async (input = {}) => {
    const executorModule = await import(modulePath)
    return executorModule[exportName](input)
  }
}

export const GRID_SCENARIO_EXECUTORS = createScenarioExecutorRegistry({
  bindings: [{
    executorId: "grid.lifecycle",
    execute: createLazyExecutor({
      modulePath: "../lifecycle/executor.js",
      exportName: "executeGridLifecycleScenario",
    }),
  }],
})
