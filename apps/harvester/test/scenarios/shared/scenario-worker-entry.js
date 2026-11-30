import { startScenarioWorker } from "../../../src/infrastructure/scenario-runner/scenario-worker.js"
import { SCENARIO_WORKER_ADAPTERS } from "./worker-adapters.js"

startScenarioWorker({
  adapters: SCENARIO_WORKER_ADAPTERS,
})
