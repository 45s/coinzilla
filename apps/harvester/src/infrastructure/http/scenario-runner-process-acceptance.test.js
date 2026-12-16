import test from "node:test"
import assert from "node:assert/strict"
import { createScenarioRunnerHost } from "./create-scenario-runner-host.js"
import { handleScenarioRunnerRequest } from "./scenario-runner-api.js"
import { createNodeGuardedSimulationLauncher } from "../scenario-runner/create-node-guarded-simulation-launcher.js"
import { createProcessScenarioAdapter } from "../scenario-runner/create-process-scenario-adapter.js"
import { getLegacyPositionReducerRunnerCatalog } from "../../../test/scenarios/legacy-position-reducer/runner-adapter.js"
import { legacyPositionReducerScenarioRegistry } from "../../../test/scenarios/legacy-position-reducer/registry/index.js"
import { getCgConservativeScenarioRegistration } from "../../../test/scenarios/conservative/registry/dsr-catalog.js"
import { createScenarioGraphExecutionPayload } from "../../../test/scenarios/shared/create-scenario-graph-execution-payload.js"

const MAX_STORED_SCENARIO_RUNS = 100

function assertLegacyPositionReducerRuntimeScenarioResult({ result }) {
  assert.equal(result.status, "Completed", JSON.stringify(result))
  assert.equal(result.output.source, "production-harvester-runtime")
  assert.equal(result.output.scenarioId, "RS-RUNTIME-SELL-SUBMISSION-001")
  assert.equal(result.output.passed, true, JSON.stringify(result.output.assertions))
  assert.equal(result.replayProvenance.verified, false,
    "The test-only launcher must not fabricate trusted build provenance.")
  assert.ok(result.replayProvenance.missing.includes("verified build artifact provenance is unavailable"),
    "The run must report that immutable build-artifact provenance is not available.")
  assert.equal(result.output.output.productionAssertionsPass, true, JSON.stringify(result.output.assertions))
  assert.equal(result.output.output.action.side, "SELL")
  assert.equal(result.output.output.action.quantity, "55")
  assert.equal(result.output.output.submitted, true)
  assert.equal(result.output.output.userDataQueueDrained, true)
  assert.equal(result.output.output.buySubmissionCallCount, 1)
  assert.ok(result.output.assertions.every((assertion) => assertion.passed === true))
  assert.ok(result.output.trace.some((step) => step.source === "startHarvester"))
  assert.ok(result.output.trace.some((step) => step.source === "HarvesterUserDataEventHandler"))
}

function assertLegacyPositionReducerRuntimeReplayBlocked({ host, runId }) {
  const blockedReplay = host.runner.replay(runId)
  assert.equal(blockedReplay.status, "Blocked",
    "Matching source revision alone must not enable exact replay.")
  assert.match(blockedReplay.diagnostics[0], /verified build artifact provenance/)
}

function assertLegacyPositionReducerRuntimeStatusEvents({ updates, runId }) {
  const statuses = updates
    .filter((event) => event.data.runId === runId)
    .map((event) => event.data.status)
  assert.ok(statuses.indexOf("Running") > statuses.indexOf("Starting"))
  assert.equal(statuses.at(-1), "Completed")
}

test("host executes the registered production RS runtime scenario in a child process with simulation-only ports", async () => {
  const registeredScenario = getLegacyPositionReducerRunnerCatalog({ scenarioDefinitions: legacyPositionReducerScenarioRegistry }).find((item) =>
    item.id === "RS-RUNTIME-SELL-SUBMISSION-001")
  const scenario = {
    ...registeredScenario,
    status: "IMPLEMENTED",
    executionStatus: "EXECUTABLE",
    executable: true,
    readinessReasons: [],
  }
  Object.defineProperty(scenario, "canonicalDefinition", {
    value: legacyPositionReducerScenarioRegistry.find(({ id }) => id === scenario.id),
  })
  const adapter = createProcessScenarioAdapter({
    strategyId: "legacy-position-reducer",
    spawnSandboxedWorker: createNodeGuardedSimulationLauncher(),
  })
  const updates = []
  assert.equal(adapter.simulationBoundaryVerified, true,
    "The trusted Node guarded-simulation launcher must satisfy the simulation boundary.")
  assert.equal(adapter.osSandboxVerified, false,
    "A Node guarded-simulation worker must never claim OS-level sandbox verification.")
  const host = createScenarioRunnerHost({
    adapters: [adapter],
    strategyRegistrations: [{
      strategyId: "legacy-position-reducer",
      strategyKey: "LPR",
      strategyName: "Legacy Position Reducer",
      scenarios: [scenario],
    }],
    eventBus: {
      publish: (event) => updates.push(event),
    },
  })

  try {
    assert.equal(host.catalog[0].scenarios[0].executable, true,
      JSON.stringify(host.catalog[0].scenarios[0]))
    const accepted = host.runner.submit({
      strategyId: "legacy-position-reducer",
      scenarioId: scenario.id,
      input: scenario.input,
    })
    const result = await host.runner.waitForRun(accepted.runId)

    assertLegacyPositionReducerRuntimeScenarioResult({ result })
    assertLegacyPositionReducerRuntimeReplayBlocked({
      host,
      runId: accepted.runId,
    })
    assertLegacyPositionReducerRuntimeStatusEvents({
      updates,
      runId: accepted.runId,
    })
  } finally {
    await host.runner.close()
  }
})


test("host executes a Conservative recovery-dust application scenario through the isolated worker", async () => {
  const registration = getCgConservativeScenarioRegistration()
  const scenario = registration.scenarios.find((item) => item.id === "CON-RECOVERY-002")
  const adapter = createProcessScenarioAdapter({
    strategyId: "CG-conservative",
    spawnSandboxedWorker: createNodeGuardedSimulationLauncher(),
  })
  const host = createScenarioRunnerHost({
    adapters: [adapter],
    strategyRegistrations: [registration],
  })

  try {
    const catalogScenario = host.catalog[0].scenarios.find((item) => item.id === scenario.id)
    assert.equal(catalogScenario.executable, true,
      "The Conservative recovery-dust scenario must be executable through its registered isolated application adapter.")
    const accepted = host.runner.submit({
      strategyId: "CG-conservative",
      scenarioId: scenario.id,
      input: catalogScenario.defaultInput,
    })
    const result = await host.runner.waitForRun(accepted.runId)

    assert.equal(result.status, "Completed", JSON.stringify(result))
    assert.equal(result.output.passed, true,
      "The production Portfolio workflow must complete the valid dust recovery cycle.")
    assert.equal(result.output.source, "production-application-workflow",
      "The Dashboard result must identify the real application workflow as its execution source.")
    assert.ok(result.output.trace.some((step) => step.source === "createPortfolioWorkflow.updateTradingAccounting"),
      "The trace must show canonical fills applied through the production accounting use case.")
    assert.ok(result.output.trace.some((step) => step.source === "createPortfolioWorkflow.completeRecoveryCycle"),
      "The trace must show the production recovery-cycle completion workflow.")
    assert.ok(result.output.trace.some((step) => step.source === "recordRecoveryCycleCompleted"),
      "The trace must show the production durable completion recorder behind a run-local store port.")
  } finally {
    await host.runner.close()
  }
})

test("host executes the Conservative filter lifecycle through the production worker adapter", async () => {
  const registration = getCgConservativeScenarioRegistration()
  const scenario = registration.scenarios.find((item) => item.id === "CON-FILTER-002")
  const adapter = createProcessScenarioAdapter({
    strategyId: "CG-conservative",
    spawnSandboxedWorker: createNodeGuardedSimulationLauncher(),
  })
  const host = createScenarioRunnerHost({
    adapters: [adapter],
    strategyRegistrations: [registration],
  })

  try {
    const catalogScenario = host.catalog[0].scenarios.find((item) => item.id === scenario.id)
    assert.equal(catalogScenario.executable, true,
      "The isolated CG adapter and declared input schema must make the filter lifecycle scenario executable.")
    const accepted = host.runner.submit({
      strategyId: "CG-conservative",
      scenarioId: scenario.id,
      input: scenario.input,
    })
    const result = await host.runner.waitForRun(accepted.runId)

    assert.equal(result.status, "Completed", JSON.stringify(result))
    assert.equal(result.output.source, "production-domain-functions")
    assert.equal(result.output.scenarioId, "CON-FILTER-002")
    assert.equal(result.output.passed, true, JSON.stringify(result.output.assertions))
    assert.ok(result.output.trace.some((step) => step.source === "evaluateConservativeStrategy"),
      "The isolated worker must execute the same Conservative decision function used by trading.")
    assert.ok(result.output.trace.some((step) => step.source === "createMarketMetadataCache"),
      "The isolated worker must execute the same exchange-filter cache used by trading.")
    assert.ok(result.output.trace.some((step) => step.source === "classifySubmissionFailure"),
      "The isolated worker must use the production broker-rejection classifier.")
    assert.ok(result.output.trace.some((step) => step.source === "refreshFiltersAfterDefiniteBrokerRejection"),
      "The isolated worker must use the production rejection-triggered filter refresh handler.")
  } finally {
    await host.runner.close()
  }
})


function createDsrApiResponse() {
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

function createDsrApiRequest({ method, url, body = "" }) {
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

async function requestDsrApi({ host, method, url, body }) {
  const response = createDsrApiResponse()
  await handleScenarioRunnerRequest({
    request: createDsrApiRequest({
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

async function getLegacyPositionReducerApiRegistration({ host, registration, scenarioCount }) {
  const response = await requestDsrApi({
    host,
    method: "GET",
    url: "/api/v1/scenario-runner/catalog",
  })
  assert.equal(response.status, 200, response.body)
  const apiRegistration = JSON.parse(response.body).data.find((item) =>
    item.strategyId === registration.strategyId)
  assert.ok(apiRegistration,
    `The public DSR API must publish the canonical Legacy Position Reducer registration. ` +
    `Host catalog: ${JSON.stringify(host.catalog.map(({ strategyId, strategyKey }) => ({
      strategyId,
      strategyKey,
    })))}; ` +
    `API response: ${response.body}`)
  assert.equal(apiRegistration.scenarios.length, scenarioCount,
    "The public DSR API must expose the complete canonical Legacy Position Reducer inventory.")
  return apiRegistration
}

function createLegacyPositionReducerDsrExecutionCases({
      scenario,
      definition,
    }) {
  const graphSubcases = (definition.subcases ?? [])
    .filter((subcase) => Array.isArray(subcase.graphSteps))
  if (graphSubcases.length === 0) {
    return [{
      id: "canonical",
      input: scenario.defaultInput ?? {},
      execution: createScenarioGraphExecutionPayload({ scenario: definition }),
      expectedThen: undefined,
      isGraphSubcase: false,
    }]
  }
  return graphSubcases.map((subcase) => ({
    id: subcase.id,
    input: subcase.input ?? definition.defaultInput ?? definition.input ?? scenario.defaultInput ?? {},
    execution: createScenarioGraphExecutionPayload({
      scenario: definition,
      steps: subcase.graphSteps,
    }),
    expectedThen: subcase.then,
    isGraphSubcase: true,
  }))
}

async function executeLegacyPositionReducerDsrScenario({ host, registration, scenario, executionCase }) {
  const definition = registration.scenarios.find((candidate) => candidate.id === scenario.id)
  assert.ok(definition, `Scenario ${scenario.id} must resolve to its canonical definition.`)
  assert.equal(scenario.executionStatus, "EXECUTABLE")
  assert.equal(scenario.inputSchema?.type, "object",
    `Scenario ${scenario.id} must publish a validated object input schema.`)
  const response = await requestDsrApi({
    host,
    method: "POST",
    url: "/api/v1/scenario-runner/runs",
    body: JSON.stringify({
      strategyId: registration.strategyId,
      scenarioId: scenario.id,
      input: executionCase.input,
      ...(executionCase.execution === undefined ? {} : { execution: executionCase.execution }),
    }),
  })
  assert.equal(response.status, 202,
    `Scenario ${scenario.id}/${executionCase.id} must be accepted: ${response.body}`)
  const accepted = JSON.parse(response.body).data
  const result = await host.runner.waitForRun(accepted.runId)
  assert.equal(result.status, "Completed",
    `Scenario ${scenario.id}/${executionCase.id} must complete: ${JSON.stringify(result)}`)
  assert.equal(result.output.passed, true,
    `Scenario ${scenario.id}/${executionCase.id} must pass its independent assertions.`)
  if (executionCase.isGraphSubcase) {
    const actualBusinessState = result.output.businessState ?? result.output.output
    for (const [key, expected] of Object.entries(executionCase.expectedThen)) {
      assert.equal(
        actualBusinessState[key],
        expected,
        `Scenario ${scenario.id}/${executionCase.id} must satisfy Then field "${key}".`,
      )
    }
  }
  assert.ok(result.output.source?.startsWith("production"))
  assert.ok(result.output.trace?.length > 0)
  const detail = await requestDsrApi({
    host,
    method: "GET",
    url: `/api/v1/scenario-runner/runs/${encodeURIComponent(accepted.runId)}`,
  })
  assert.equal(detail.status, 200, detail.body)
  const detailData = JSON.parse(detail.body).data
  assert.equal(detailData.status, "Completed")
  assert.equal(detailData.output.passed, true)
  return accepted.runId
}

async function executeLegacyPositionReducerDsrInventory({ host, registration, scenarios }) {
  const completedRunIds = []
  for (const scenario of scenarios) {
    const definition = registration.scenarios.find((candidate) => candidate.id === scenario.id)
    const executionCases = createLegacyPositionReducerDsrExecutionCases({
      scenario,
      definition,
    })
    for (const executionCase of executionCases) {
      const runId = await executeLegacyPositionReducerDsrScenario({
        host,
        registration,
        scenario,
        executionCase,
      })
      completedRunIds.push(runId)
    }
  }
  return completedRunIds
}

async function assertLegacyPositionReducerDsrHistory({ host, completedRunIds }) {
  const response = await requestDsrApi({
    host,
    method: "GET",
    url: "/api/v1/scenario-runner/runs",
  })
  assert.equal(response.status, 200, response.body)
  const history = JSON.parse(response.body).data
  const expectedRetainedRunIds = completedRunIds.slice(-MAX_STORED_SCENARIO_RUNS)
  assert.equal(history.length, expectedRetainedRunIds.length,
    "The public DSR API must retain the newest 100 completed runs under its bounded history policy.")
  assert.deepEqual(
    history.map((run) => run.runId).sort(),
    expectedRetainedRunIds.sort(),
    "The public DSR history must retain the exact newest run identities.",
  )
  assert.ok(history.every((run) =>
    run.status === "Completed" && run.output?.passed === true),
  "Every retained public DSR history record must be a successful completed run.")
}

function assertEveryLegacyPositionReducerScenarioIsExecutable({ scenarios }) {
  const executable = scenarios.filter((scenario) => scenario.executable === true &&
    scenario.executionStatus === "EXECUTABLE")
  const partialGraph = scenarios.find((scenario) => scenario.id === "RS-RUNTIME-GRAPH-002")
  assert.ok(executable.length > 0,
    "The public catalogue must expose the verified executable Recovery Seller scenarios.")
  assert.equal(partialGraph?.executable, false,
    "The partial cross-strategy graph must not be advertised as executable.")
  assert.equal(partialGraph?.executionStatus, "BLOCKED",
    "The partial cross-strategy graph must remain blocked in the public catalogue.")
  assert.ok(partialGraph?.readinessReasons.some((reason) => reason.includes("#2088")),
    "The partial graph readiness reason must identify its follow-up proof task.")
}

test("every executable Legacy Position Reducer scenario is exposed and runnable through the public DSR API", async () => {
  const scenarios = getLegacyPositionReducerRunnerCatalog({ scenarioDefinitions: legacyPositionReducerScenarioRegistry })
  const registration = {
    strategyId: "legacy-position-reducer",
    strategyKey: "LPR",
    strategyName: "Legacy Position Reducer",
    scenarios,
  }
  const adapter = createProcessScenarioAdapter({
    strategyId: "legacy-position-reducer",
    spawnSandboxedWorker: createNodeGuardedSimulationLauncher(),
  })
  assert.equal(adapter.simulationBoundaryVerified, true)
  assert.equal(adapter.osSandboxVerified, false)
  const host = createScenarioRunnerHost({
    adapters: [adapter],
    strategyRegistrations: [registration],
  })
  try {
    const apiRegistration = await getLegacyPositionReducerApiRegistration({
      host,
      registration,
      scenarioCount: scenarios.length,
    })
    const executableScenarios = apiRegistration.scenarios.filter((scenario) =>
      scenario.executable === true)
    assert.ok(executableScenarios.length > 0)
    const completedRunIds = await executeLegacyPositionReducerDsrInventory({
      host,
      registration,
      scenarios: executableScenarios,
    })
    await assertLegacyPositionReducerDsrHistory({
      host,
      completedRunIds,
    })
    assertEveryLegacyPositionReducerScenarioIsExecutable({
      scenarios: apiRegistration.scenarios,
    })
  } finally {
    await host.runner.close()
  }
})
