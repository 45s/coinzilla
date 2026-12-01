import assert from "node:assert/strict"
import test from "node:test"
import { fork } from "node:child_process"
import { createScenarioRunnerHost } from "../../../../src/infrastructure/http/create-scenario-runner-host.js"
import { handleScenarioRunnerRequest } from "../../../../src/infrastructure/http/scenario-runner-api.js"
import { createProcessScenarioAdapter } from "../../../../src/infrastructure/scenario-runner/create-process-scenario-adapter.js"
import { getCgConservativeScenarioRegistration } from "./registry/dsr-catalog.js"

function createTestSandboxLauncher() {
  const launcher = ({ workerPath, env, execArgv, stdio }) => fork(workerPath, [], {
    env,
    execArgv,
    stdio,
  })
  launcher.isolationAttestation = {
    level: "os",
    networkAccess: "deny",
    filesystemAccess: "read-only-allowlisted-runtime",
    processExecution: "deny-child-processes",
    memoryLimitBytes: 268_435_456,
    cpuTimeLimitMs: 30_000,
    wallTimeLimitMs: 30_000,
    maxOutputBytes: 1_048_576,
    bwrapSha256: "a".repeat(64),
    prlimitSha256: "b".repeat(64),
    shellSha256: "c".repeat(64),
    nodeRuntimeSha256: "d".repeat(64),
    cgroupV2Verified: true,
  }
  return launcher
}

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
    spawnSandboxedWorker: createTestSandboxLauncher(),
  })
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

    const executableScenarios = apiRegistration.scenarios.filter((scenario) =>
      scenario.executable === true)
    assert.ok(executableScenarios.length > 0,
      "The acceptance test must execute every Conservative scenario currently advertised as executable.")

    for (const scenario of executableScenarios) {
      assert.equal(scenario.executionStatus, "EXECUTABLE",
        `Scenario ${scenario.id} must be advertised as executable only with a resolved production executor.`)
      assert.equal(scenario.inputSchema?.type, "object",
        `Scenario ${scenario.id} must publish its validated JSON input contract.`)
      assert.ok(scenario.execution?.executorId,
        `Scenario ${scenario.id} must expose its stable executor binding in the Harvester API.`)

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
    }
  } finally {
    await host.runner.close()
  }
})
