import assert from "node:assert/strict"
import test from "node:test"
import { createScenarioRunnerHost } from "../../../src/infrastructure/http/create-scenario-runner-host.js"
import { handleScenarioRunnerRequest } from "../../../src/infrastructure/http/scenario-runner-api.js"
import { createProcessScenarioAdapter } from "../../../src/infrastructure/scenario-runner/create-process-scenario-adapter.js"
import { createNodeGuardedSimulationLauncher } from "../../../src/infrastructure/scenario-runner/create-node-guarded-simulation-launcher.js"
import { getCgConservativeScenarioRegistration } from "./registry/dsr-catalog.js"
import { CONSERVATIVE_SCENARIO_EXECUTORS } from "./executors/registry.js"

function createApiResponse() {
  return {
    status: null,
    body: "",
    writeHead(status) {
      this.status = status
    },
    end(body) {
      this.body = body
    },
  }
}

function createApiRequest({ method, url, body = "" }) {
  return {
    method,
    url,
    headers: {},
    async *[Symbol.asyncIterator]() {
      if (body) {
        yield Buffer.from(body)
      }
    },
  }
}

async function requestScenarioApi({ host, method, url, body }) {
  const response = createApiResponse()
  await handleScenarioRunnerRequest({
    request: createApiRequest({
      method,
      url,
      body,
    }),
    response,
    pathname: url,
    runner: host.runner,
    catalog: host.catalog,
  })
  return response
}

function createHost({ registration }) {
  const adapter = createProcessScenarioAdapter({
    strategyId: "CG-conservative",
    spawnSandboxedWorker: createNodeGuardedSimulationLauncher(),
  })
  assert.equal(adapter.simulationBoundaryVerified, true,
    "The API acceptance must use the repository's trusted guarded-simulation launcher.")
  assert.equal(adapter.osSandboxVerified, false,
    "Node guards must never be represented as OS-level sandbox isolation.")
  return createScenarioRunnerHost({
    adapters: [adapter],
    strategyRegistrations: [registration],
  })
}

async function executeScenarioThroughPublicApi({ host, strategyId, scenario }) {
  const submitResponse = await requestScenarioApi({
    host,
    method: "POST",
    url: "/api/v1/scenario-runner/runs",
    body: JSON.stringify({
      strategyId,
      scenarioId: scenario.id,
      input: scenario.defaultInput,
    }),
  })
  assert.equal(submitResponse.status, 202,
    `Scenario ${scenario.id} must be accepted by the public DSR API: ${submitResponse.body}`)
  const accepted = JSON.parse(submitResponse.body).data
  const result = await host.runner.waitForRun(accepted.runId)
  assert.equal(result.status, "Completed",
    `Scenario ${scenario.id} must complete: ${JSON.stringify(result)}`)
  assert.equal(result.output.passed, true,
    `Scenario ${scenario.id} must pass production assertions: ${JSON.stringify(result.output.assertions)}`)
  assert.ok(Array.isArray(result.output.assertions) && result.output.assertions.length > 0,
    `Scenario ${scenario.id} must return independent assertion evidence.`)
  assert.ok(result.output.assertions.every((assertion) =>
    assertion.passed === true && typeof assertion.name === "string" && assertion.name.trim().length > 0),
  `Every independent assertion for ${scenario.id} must be named and pass.`)
  assert.ok(result.output.source.startsWith("production"),
    `Scenario ${scenario.id} must identify its production source.`)
  assert.ok(result.output.trace.length > 0,
    `Scenario ${scenario.id} must return production traces.`)
  await assertRunHistoryDetail({
    host,
    runId: accepted.runId,
    scenarioId: scenario.id,
  })
}

async function assertRunHistoryDetail({ host, runId, scenarioId }) {
  const response = await requestScenarioApi({
    host,
    method: "GET",
    url: `/api/v1/scenario-runner/runs/${encodeURIComponent(runId)}`,
  })
  assert.equal(response.status, 200,
    `Scenario ${scenarioId} must be retrievable from public run history.`)
  const historyDetail = JSON.parse(response.body).data
  assert.equal(historyDetail.status, "Completed")
  assert.equal(historyDetail.output.passed, true)
  assert.ok(historyDetail.output.assertions?.length > 0,
    `Scenario ${scenarioId} history must retain independent assertions.`)
}

async function assertCompleteRunHistory({ host }) {
  const response = await requestScenarioApi({
    host,
    method: "GET",
    url: "/api/v1/scenario-runner/runs",
  })
  assert.equal(response.status, 200, response.body)
  const history = JSON.parse(response.body).data
  assert.equal(history.length, 23,
    "Public DSR history must retain one completed run for every canonical Conservative scenario.")
  assert.ok(history.every((run) => run.status === "Completed" && run.output?.passed === true),
    "Every DSR history entry must preserve completed status and passing assertions.")
}

test("every declared Conservative DSR executor completes through the public catalogue and run API", async () => {
  const registration = getCgConservativeScenarioRegistration()
  const scenarioExecutorIds = registration.scenarios.map((scenario) => scenario.execution.executorId)
  assert.equal(scenarioExecutorIds.length, 23,
    "Every canonical Conservative scenario must declare its own executor ID.")
  assert.equal(new Set(scenarioExecutorIds).size, 23,
    "The 23 canonical Conservative scenarios must resolve to 23 distinct executor registrations.")
  assert.equal(CONSERVATIVE_SCENARIO_EXECUTORS.list().length, 23,
    "The strategy-owned executor registry must contain exactly 23 unique bindings.")
  assert.deepEqual(
    [...CONSERVATIVE_SCENARIO_EXECUTORS.list()].sort(),
    [...scenarioExecutorIds].sort(),
    "Every canonical Conservative scenario must resolve to exactly one registered executor binding.",
  )
  const host = createHost({ registration })

  try {
    const catalogResponse = await requestScenarioApi({
      host,
      method: "GET",
      url: "/api/v1/scenario-runner/catalog",
    })
    assert.equal(catalogResponse.status, 200, catalogResponse.body)

    const apiRegistration = JSON.parse(catalogResponse.body).data.find((item) =>
      item.strategyId === registration.strategyId)
    assert.ok(apiRegistration,
      "The public Scenario Runner API must publish the canonical Conservative registration.")

    assert.equal(apiRegistration.scenarios.length, registration.scenarios.length,
      "The public API must expose the complete canonical Conservative inventory.")
    assert.equal(apiRegistration.scenarios.length, 23,
      "The public API must expose all twenty-three canonical Conservative scenarios.")
    const executableScenarios = apiRegistration.scenarios.filter((scenario) =>
      scenario.executable === true)
    assert.equal(executableScenarios.length, 23,
      "Every canonical Conservative scenario must be executable; a blocked scenario fails this DSR acceptance.")

    for (const scenario of executableScenarios) {
      assert.equal(scenario.executionStatus, "EXECUTABLE")
      assert.equal(scenario.inputSchema?.type, "object")
      await executeScenarioThroughPublicApi({
        host,
        strategyId: registration.strategyId,
        scenario,
      })
    }
    await assertCompleteRunHistory({ host })
  } finally {
    await host.runner.close()
  }
})
