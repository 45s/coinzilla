import { startScenarioWorker } from "./scenario-worker.js"

await startScenarioWorker({
  loadAdapters: async () => {
    await import("../../../../../packages/brokers/src/index.js")
    return []
  },
})
