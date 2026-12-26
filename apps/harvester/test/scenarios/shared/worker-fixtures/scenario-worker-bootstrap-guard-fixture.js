import { startScenarioWorker } from "../../../../src/infrastructure/scenario-runner/scenario-worker.js"

await startScenarioWorker({
  loadAdapters: async () => {
    await import("../../../../../../packages/brokers/src/index.js")
    return []
  },
})
