import test from "node:test"
import assert from "node:assert/strict"
import { fork } from "node:child_process"
import { createScenarioRunnerHost } from "../../../../src/infrastructure/http/create-scenario-runner-host.js"
import { handleScenarioRunnerRequest } from "../../../../src/infrastructure/http/scenario-runner-api.js"
import { createProcessScenarioAdapter } from "../../../../src/infrastructure/scenario-runner/create-process-scenario-adapter.js"
import { getCgConservativeScenarioRegistration } from "../registry/dsr-catalog.js"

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

async function getScenarioCatalogThroughApi({ host }) {
  const response = createApiResponse()
  await handleScenarioRunnerRequest({
    request: createApiRequest({
      method: "GET",
      url: "/api/v1/scenario-runner/catalog",
    }),
    response,
    pathname: "/api/v1/scenario-runner/catalog",
    runner: host.runner,
    catalog: host.catalog,
  })
  assert.equal(response.status, 200, response.body)
  return JSON.parse(response.body).data
}

async function submitScenarioThroughApi({ host, scenarioId, input }) {
  const response = createApiResponse()
  await handleScenarioRunnerRequest({
    request: createApiRequest({
      method: "POST",
      url: "/api/v1/scenario-runner/runs",
      body: JSON.stringify({
        strategyId: "CG-conservative",
        scenarioId,
        input,
      }),
    }),
    response,
    pathname: "/api/v1/scenario-runner/runs",
    runner: host.runner,
    catalog: host.catalog,
  })
  assert.equal(response.status, 202, response.body)
  return JSON.parse(response.body).data
}

function createTestSandboxLauncher() {
  // Test-only attestation exercises the DSR host gate; it does not apply an OS sandbox.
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

function createAdaDsrHost() {
  const registration = getCgConservativeScenarioRegistration()
  const scenario = registration.scenarios.find((item) => item.id === "CON-SELL-002")
  assert.ok(scenario, "The ADA full-cycle scenario must be in the canonical Conservative registry")
  const adapter = createProcessScenarioAdapter({
    strategyId: "CG-conservative",
    spawnSandboxedWorker: createTestSandboxLauncher(),
  })
  assert.equal(adapter.simulationBoundaryVerified, false,
    "A plain fork launcher must not be trusted as guarded simulation.")
  assert.equal(adapter.osSandboxVerified, false,
    "A plain fork launcher must never attest OS sandbox isolation.")
  const host = createScenarioRunnerHost({
    adapters: [adapter],
    strategyRegistrations: [registration],
  })
  return {
    scenario,
    host,
  }
}

function assertScenarioExecutionCounts(output) {
  assert.equal(output.buySubmissionCount, 1)
  assert.equal(output.sellSubmissionCount, 1)
  assert.equal(output.simulatedCommittedFillFactCount, 2)
  assert.equal(output.simulatedCommittedCompletionFactCount, 1)
  assert.equal(output.simulatedStoreVerified, true)
  assert.equal(output.projectedCompletedCycleCountFromFreshProjection, 1)
}

function assertScenarioCompletionAccounting(output) {
  assert.equal(output.activeQuantityAfterCompletion, "0")
  assert.equal(output.freeQuantityAfterCompletion, "0.1")
  assert.equal(output.productionCompletionFactInventoryDisposition.status, "EXCHANGE_CONSTRAINED_DUST")
  assert.equal(output.productionCompletionFactInventoryDisposition.reason, "MIN_NOTIONAL")
  assert.equal(output.productionCompletionFactInventoryDisposition.quantity, "0.1")
  assert.ok(Number(output.independentlyCalculatedNetProfit) >= 0.05,
    "The independent fill oracle must meet the configured minProfit")
}

function assertScenarioProductionTrace(output) {
  const requiredSources = [
    "createHarvesterTradingEngine.processMarketPrice",
    "createUserDataEventHandler.processOrderUpdate",
    "createUserDataEventHandler.finalizeUserDataEvent",
    "recordExecutionFill",
    "recordRecoveryCycleCompleted",
    "projectHarvesterOperationalState",
  ]
  for (const source of requiredSources) {
    assert.ok(output.trace.some((step) => step.source === source),
      `The production trace must include ${source}`)
  }
}

function assertAdaDsrResult(result) {
  assert.equal(result.status, "Completed", JSON.stringify(result))
  assert.equal(result.output.passed, true, JSON.stringify(result.output.assertions))
  assert.equal(result.output.source, "production-harvester-composition-and-operational-state-projection")
  assertScenarioExecutionCounts(result.output.output)
  assertScenarioCompletionAccounting(result.output.output)
  assertScenarioProductionTrace(result.output)
}

test("CON-SELL-002: DSR executes the full ADA recovery cycle through production Harvester composition and fresh projection of simulated committed facts", async () => {
  const { scenario, host } = createAdaDsrHost()
  try {
    const apiCatalog = await getScenarioCatalogThroughApi({ host })
    const catalogScenario = apiCatalog.find((strategy) => strategy.strategyId === "CG-conservative")
      ?.scenarios.find((item) => item.id === scenario.id)
    assert.equal(catalogScenario.executable, true,
      "The canonical ADA full-cycle scenario must be launchable from DSR")
    assert.deepEqual(catalogScenario.defaultInput, {})
    const accepted = await submitScenarioThroughApi({
      host,
      scenarioId: scenario.id,
      input: catalogScenario.defaultInput,
    })
    const result = await host.runner.waitForRun(accepted.runId)
    assertAdaDsrResult(result)
  } finally {
    await host.runner.close()
  }
})
