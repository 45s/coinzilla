import { startScenarioWorker } from "../../../src/infrastructure/scenario-runner/scenario-worker.js"

await startScenarioWorker({
  loadAdapters: async () => {
    const { SCENARIO_WORKER_ADAPTERS } = await import("./worker-adapters.js")
    return SCENARIO_WORKER_ADAPTERS
  },
})
