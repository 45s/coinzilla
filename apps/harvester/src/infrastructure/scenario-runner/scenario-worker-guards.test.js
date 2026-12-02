import test from "node:test"
import assert from "node:assert/strict"
import { fileURLToPath } from "node:url"
import { createNodeGuardedSimulationLauncher } from "./create-node-guarded-simulation-launcher.js"
import { createProcessScenarioAdapter } from "./create-process-scenario-adapter.js"

const guardFixture = fileURLToPath(new URL("./scenario-worker-guard-fixture.js", import.meta.url))

function assertGuardedWorkerResults({ result }) {
      assertGuardedWorkerResults({ result })
  } finally {
    if (previousSecret === undefined) {
      delete process.env.COINZILLA_SCENARIO_TEST_SECRET
    } else {
      process.env.COINZILLA_SCENARIO_TEST_SECRET = previousSecret
    }
  }
})
test("HSR worker installs broker import guards before loading strategy adapters", async () => {
  const workerPath = fileURLToPath(new URL("./scenario-worker-bootstrap-guard-fixture.js", import.meta.url))
  const adapter = createProcessScenarioAdapter({
    strategyId: "HSR-bootstrap-guard-probe",
    workerPath,
    spawnSandboxedWorker: createNodeGuardedSimulationLauncher(),
  })

  await assert.rejects(
    adapter.execute({
      runId: "hsr-bootstrap-broker-import-guard",
      scenarioId: "broker-bootstrap-import-guard",
      input: {},
    }),
    (error) => error.code === "NOT_ALLOWED_IN_HSR" &&
      typeof error.operation === "string" && error.operation.includes("packages/brokers"),
    "A broker import during adapter loading must preserve its typed safety code and attempted module path.",
  )
  assert.equal(await adapter.cancel({ runId: "hsr-bootstrap-broker-import-guard" }), false,
    "The bootstrap-failed HSR worker must be terminated and removed before the failed run is returned.")
})
