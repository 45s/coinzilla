import assert from "node:assert/strict"
import test from "node:test"
import { createScenarioRunnerHost } from "../../../src/infrastructure/http/create-scenario-runner-host.js"
import { handleScenarioRunnerRequest } from "../../../src/infrastructure/http/scenario-runner-api.js"
import { createProcessScenarioAdapter } from "../../../src/infrastructure/scenario-runner/create-process-scenario-adapter.js"
import { createNodeGuardedSimulationLauncher } from "../../../src/infrastructure/scenario-runner/create-node-guarded-simulation-launcher.js"
import { getCgConservativeScenarioRegistration } from "./registry/dsr-catalog.js"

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

test("every declared Conservative DSR executor completes through the public catalogue and run API", async () => {
  const registration = getCgConservativeScenarioRegistration()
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
      assert.equal(scenario.executionStatus, "EXECUTABLE",
        `Scenario ${scenario.id} must be advertised as executable only with a resolved production executor.`)
      assert.equal(scenario.inputSchema?.type, "object",
        `Scenario ${scenario.id} must publish its validated JSON input contract.`)

      const submitResponse = await requestScenarioApi({
        host,
        method: "POST",
        url: "/api/v1/scenario-runner/runs",
        body: JSON.stringify({
          strategyId: registration.strategyId,
          scenarioId: scenario.id,
          input: scenario.defaultInput,
        }),
      })
      assert.equal(submitResponse.status, 202,
        `Scenario ${scenario.id} must be accepted by the same API used by DSR: ${submitResponse.body}`)

      const accepted = JSON.parse(submitResponse.body).data
      const result = await host.runner.waitForRun(accepted.runId)
      assert.equal(result.status, "Completed",
        `Scenario ${scenario.id} must complete through the public DSR run API: ${JSON.stringify(result)}`)
      assert.equal(result.output.passed, true,
        `Scenario ${scenario.id} must pass its own production-flow assertions: ${JSON.stringify(result.output.assertions)}`)
      assert.ok(typeof result.output.source === "string" && result.output.source.startsWith("production"),
        `Scenario ${scenario.id} must identify the production behavior it exercised.`)
      assert.ok(Array.isArray(result.output.trace) && result.output.trace.length > 0,
        `Scenario ${scenario.id} must return a production execution trace, not a synthetic success response.`)

      const detailResponse = await requestScenarioApi({
        host,
        method: "GET",
        url: `/api/v1/scenario-runner/runs/${encodeURIComponent(accepted.runId)}`,
      })
      assert.equal(detailResponse.status, 200,
        `Scenario ${scenario.id} must be retrievable through the public DSR run-history detail API.`)
      const historyDetail = JSON.parse(detailResponse.body).data
      assert.equal(historyDetail.status, "Completed",
        `Scenario ${scenario.id} history must preserve its completed status.`)
      assert.equal(historyDetail.output.passed, true,
        `Scenario ${scenario.id} history must preserve its passing production assertions.`)
    }

    const historyResponse = await requestScenarioApi({
      host,
      method: "GET",
      url: "/api/v1/scenario-runner/runs",
    })
    assert.equal(historyResponse.status, 200, historyResponse.body)
    const history = JSON.parse(historyResponse.body).data
    assert.equal(history.length, 23,
      "The public DSR history API must retain one completed run for every canonical Conservative scenario.")
    assert.ok(history.every((run) => run.status === "Completed" && run.output?.passed === true),
      "Every canonical Conservative DSR history entry must retain its completed status and passing assertions.")
  } finally {
    await host.runner.close()
  }
})
