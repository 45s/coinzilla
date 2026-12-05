import test from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { createScenarioRunnerHost } from "./create-scenario-runner-host.js"
import { createFileScenarioWorkspaceStore } from "../persistence/create-file-scenario-workspace-store.js"
import { handleScenarioRunnerRequest } from "./scenario-runner-api.js"
import { createNodeGuardedSimulationLauncher } from "../scenario-runner/create-node-guarded-simulation-launcher.js"
import { createProcessScenarioAdapter } from "../scenario-runner/create-process-scenario-adapter.js"
import { getRecoverySellerRunnerCatalog } from "../../../test/scenarios/recovery-seller/runner-adapter.js"
import { recoverySellerScenarioRegistry } from "../../../test/scenarios/recovery-seller/registry/index.js"
import { getCgConservativeScenarioRegistration } from "../../../test/scenarios/conservative/registry/dsr-catalog.js"
import { createScenarioGraphExecutionPayload } from "../../../test/scenarios/shared/create-scenario-graph-execution-payload.js"

function assertRecoverySellerRuntimeScenarioResult({ result }) {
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
  assert.equal(result.output.output.action.quantity, "50")
  assert.equal(result.output.output.submitted, true)
  assert.equal(result.output.output.userDataQueueDrained, true)
  assert.equal(result.output.output.buySubmissionCallCount, 1)
  assert.ok(result.output.assertions.every((assertion) => assertion.passed === true))
  assert.ok(result.output.trace.some((step) => step.source === "startHarvester"))
  assert.ok(result.output.trace.some((step) => step.source === "HarvesterUserDataEventHandler"))
}

function assertRecoverySellerRuntimeReplayBlocked({ host, runId }) {
  const blockedReplay = host.runner.replay(runId)
  assert.equal(blockedReplay.status, "Blocked",
    "Matching source revision alone must not enable exact replay.")
  assert.match(blockedReplay.diagnostics[0], /verified build artifact provenance/)
}

function assertRecoverySellerRuntimeStatusEvents({ updates, runId }) {
  const statuses = updates
    .filter((event) => event.data.runId === runId)
    .map((event) => event.data.status)
  assert.ok(statuses.indexOf("Running") > statuses.indexOf("Starting"))
  assert.equal(statuses.at(-1), "Completed")
}

test("host executes the registered production RS runtime scenario in a child process with simulation-only ports", async () => {
  const registeredScenario = getRecoverySellerRunnerCatalog({ scenarioDefinitions: recoverySellerScenarioRegistry }).find((item) =>
    item.id === "RS-RUNTIME-SELL-SUBMISSION-001")
  const scenario = {
    ...registeredScenario,
    status: "IMPLEMENTED",
    executionStatus: "EXECUTABLE",
    executable: true,
    readinessReasons: [],
  }
  Object.defineProperty(scenario, "canonicalDefinition", {
    value: recoverySellerScenarioRegistry.find(({ id }) => id === scenario.id),
  })
  const adapter = createProcessScenarioAdapter({
    strategyId: "RS",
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
      strategyId: "RS",
      strategyName: "Recovery Seller",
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
      strategyId: "RS",
      scenarioId: scenario.id,
      input: scenario.input,
    })
    const result = await host.runner.waitForRun(accepted.runId)

    assertRecoverySellerRuntimeScenarioResult({ result })
    assertRecoverySellerRuntimeReplayBlocked({
      host,
      runId: accepted.runId,
    })
    assertRecoverySellerRuntimeStatusEvents({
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
    workspace: host.workspace,
  })
  return response
}

async function getRecoverySellerApiRegistration({ host, registration, scenarioCount }) {
  const response = await requestDsrApi({
    host,
    method: "GET",
    url: "/api/v1/scenario-runner/catalog",
  })
  assert.equal(response.status, 200, response.body)
  const apiRegistration = JSON.parse(response.body).data.find((item) =>
    item.strategyId === registration.strategyId)
  assert.ok(apiRegistration,
    "The public DSR API must publish the canonical Recovery Seller registration.")
  assert.equal(apiRegistration.scenarios.length, scenarioCount,
    "The public DSR API must expose the complete canonical Recovery Seller inventory.")
  return apiRegistration
}

async function executeRecoverySellerDsrScenario({ host, registration, scenario }) {
  const definition = registration.scenarios.find((candidate) => candidate.id === scenario.id)
  assert.ok(definition, `Scenario ${scenario.id} must resolve to its canonical definition.`)
  assert.equal(scenario.executionStatus, "EXECUTABLE")
  assert.equal(scenario.inputSchema?.type, "object",
    `Scenario ${scenario.id} must publish a validated object input schema.`)
  const execution = createScenarioGraphExecutionPayload({ scenario: definition })
  const response = await requestDsrApi({
    host,
    method: "POST",
    url: "/api/v1/scenario-runner/runs",
    body: JSON.stringify({
      strategyId: registration.strategyId,
      scenarioId: scenario.id,
      input: scenario.defaultInput,
      ...(execution === undefined ? {} : { execution }),
    }),
  })
  assert.equal(response.status, 202,
    `Scenario ${scenario.id} must be accepted: ${response.body}`)
  const accepted = JSON.parse(response.body).data
  const result = await host.runner.waitForRun(accepted.runId)
  assert.equal(result.status, "Completed",
    `Scenario ${scenario.id} must complete: ${JSON.stringify(result)}`)
  assert.equal(result.output.passed, true,
    `Scenario ${scenario.id} must pass its independent assertions.`)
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
}

async function executeRecoverySellerDsrInventory({ host, registration, scenarios }) {
  for (const scenario of scenarios) {
    await executeRecoverySellerDsrScenario({
      host,
      registration,
      scenario,
    })
  }
}

async function assertRecoverySellerDsrHistory({ host, expectedRunCount }) {
  const response = await requestDsrApi({
    host,
    method: "GET",
    url: "/api/v1/scenario-runner/runs",
  })
  assert.equal(response.status, 200, response.body)
  const history = JSON.parse(response.body).data
  assert.equal(history.length, expectedRunCount)
  assert.ok(history.every((run) =>
    run.status === "Completed" && run.output?.passed === true))
}

function assertEveryRecoverySellerScenarioIsExecutable({ scenarios }) {
  const blocked = scenarios.filter((scenario) => scenario.executable !== true ||
    scenario.executionStatus !== "EXECUTABLE")
  assert.deepEqual(blocked.map(({ id, executionStatus, readinessReasons }) => ({
    id,
    executionStatus,
    readinessReasons,
  })), [],
  "Every canonical Recovery Seller scenario must have a validated production-flow DSR executor.")
}

test("public DSR API persists and resumes graph sessions through the production runtime executor", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "coinzilla-dsr-process-workspace-"))
  const scenarios = getRecoverySellerRunnerCatalog({
    scenarioDefinitions: recoverySellerScenarioRegistry,
  })
  const registration = {
    strategyId: "RS",
    strategyName: "Recovery Seller",
    scenarios,
  }
  const scenario = scenarios.find((item) => item.id === "RS-RUNTIME-GRAPH-001")
  assert.ok(scenario, "The canonical production runtime graph scenario must be registered.")
  assert.equal(scenario.executionStatus, "EXECUTABLE")
  assert.equal(scenario.executable, true)

  const adapter = createProcessScenarioAdapter({
    strategyId: "RS",
    spawnSandboxedWorker: createNodeGuardedSimulationLauncher(),
  })
  const createHost = () => createScenarioRunnerHost({
    adapters: [adapter],
    strategyRegistrations: [registration],
    workspaceStore: createFileScenarioWorkspaceStore({ directory }),
  })
  let host = createHost()

  try {
    const catalogueResponse = await requestDsrApi({
      host,
      method: "GET",
      url: "/api/v1/scenario-runner/catalog",
    })
    assert.equal(catalogueResponse.status, 200, catalogueResponse.body)
    const publishedScenario = JSON.parse(catalogueResponse.body).data
      .find((item) => item.strategyId === "RS")
      .scenarios.find((item) => item.id === scenario.id)
    assert.equal(publishedScenario.executionStatus, "EXECUTABLE")
    assert.equal(publishedScenario.executable, true)

    const createdResponse = await requestDsrApi({
      host,
      method: "POST",
      url: "/api/v1/scenario-runner/sessions",
      body: JSON.stringify({
        strategyId: "RS",
        scenarioId: scenario.id,
        input: publishedScenario.defaultInput,
      }),
    })
    assert.equal(createdResponse.status, 201, createdResponse.body)
    const createdSession = JSON.parse(createdResponse.body).data
    assert.equal(createdSession.status, "READY")
    assert.equal(createdSession.currentNodeId, "start")

    const firstStepResponse = await requestDsrApi({
      host,
      method: "POST",
      url: `/api/v1/scenario-runner/sessions/${createdSession.sessionId}/steps`,
      body: JSON.stringify({
        transitionId: "observe-market",
        event: { type: "MARKET_TICK", price: "3" },
      }),
    })
    assert.equal(firstStepResponse.status, 200, firstStepResponse.body)
    const firstSession = JSON.parse(firstStepResponse.body).data
    assert.equal(firstSession.currentNodeId, "market-observed")
    assert.equal(firstSession.replaySequence.length, 1)
    assert.ok(firstSession.latestRunId)

    const firstRunResponse = await requestDsrApi({
      host,
      method: "GET",
      url: `/api/v1/scenario-runner/runs/${encodeURIComponent(firstSession.latestRunId)}`,
    })
    assert.equal(firstRunResponse.status, 200, firstRunResponse.body)
    const firstRun = JSON.parse(firstRunResponse.body).data
    assert.equal(firstRun.status, "Completed")
    assert.equal(firstRun.output.passed, true)

    const firstProfileResponse = await requestDsrApi({
      host,
      method: "POST",
      url: "/api/v1/scenario-runner/profiles",
      body: JSON.stringify({
        strategyId: "RS",
        scenarioId: scenario.id,
        name: "Market observed",
        input: publishedScenario.defaultInput,
        replaySequence: firstSession.replaySequence,
      }),
    })
    assert.equal(firstProfileResponse.status, 201, firstProfileResponse.body)
    const firstProfile = JSON.parse(firstProfileResponse.body).data

    const replayResponse = await requestDsrApi({
      host,
      method: "POST",
      url: "/api/v1/scenario-runner/sessions/from-profile",
      body: JSON.stringify({ profileId: firstProfile.profileId }),
    })
    assert.equal(replayResponse.status, 201, replayResponse.body)
    const replayedSession = JSON.parse(replayResponse.body).data
    assert.equal(replayedSession.currentNodeId, "market-observed")
    assert.equal(replayedSession.replaySequence.length, 1)

    const secondStepResponse = await requestDsrApi({
      host,
      method: "POST",
      url: `/api/v1/scenario-runner/sessions/${replayedSession.sessionId}/steps`,
      body: JSON.stringify({
        transitionId: "submit-buy",
        event: { type: "MARKET_TICK", price: "2" },
      }),
    })
    assert.equal(secondStepResponse.status, 200, secondStepResponse.body)
    const completedSession = JSON.parse(secondStepResponse.body).data
    assert.equal(completedSession.currentNodeId, "buy-submitted")
    assert.equal(completedSession.status, "COMPLETED")
    assert.equal(completedSession.replaySequence.length, 2)

    const secondProfileResponse = await requestDsrApi({
      host,
      method: "POST",
      url: "/api/v1/scenario-runner/profiles",
      body: JSON.stringify({
        strategyId: "RS",
        scenarioId: scenario.id,
        name: "Buy submitted",
        input: publishedScenario.defaultInput,
        replaySequence: completedSession.replaySequence,
      }),
    })
    assert.equal(secondProfileResponse.status, 201, secondProfileResponse.body)

    const resetResponse = await requestDsrApi({
      host,
      method: "POST",
      url: `/api/v1/scenario-runner/sessions/${replayedSession.sessionId}/reset`,
    })
    assert.equal(resetResponse.status, 200, resetResponse.body)
    const resetSession = JSON.parse(resetResponse.body).data
    assert.equal(resetSession.status, "READY")
    assert.equal(resetSession.currentNodeId, "start")
    assert.deepEqual(resetSession.replaySequence, [])

    const deleteResponse = await requestDsrApi({
      host,
      method: "DELETE",
      url: `/api/v1/scenario-runner/sessions/${createdSession.sessionId}`,
    })
    assert.equal(deleteResponse.status, 200, deleteResponse.body)

    await host.runner.close()
    host = createHost()

    const profilesAfterRestart = await requestDsrApi({
      host,
      method: "GET",
      url: "/api/v1/scenario-runner/profiles",
    })
    assert.equal(profilesAfterRestart.status, 200, profilesAfterRestart.body)
    assert.deepEqual(
      JSON.parse(profilesAfterRestart.body).data.map((profile) => profile.name).sort(),
      ["Buy submitted", "Market observed"],
    )

    const sessionsAfterRestart = await requestDsrApi({
      host,
      method: "GET",
      url: "/api/v1/scenario-runner/sessions",
    })
    assert.equal(sessionsAfterRestart.status, 200, sessionsAfterRestart.body)
    const persistedSessions = JSON.parse(sessionsAfterRestart.body).data
    assert.equal(persistedSessions.length, 1)
    assert.equal(persistedSessions[0].sessionId, replayedSession.sessionId)
    assert.equal(persistedSessions[0].status, "READY")
    assert.equal(persistedSessions[0].currentNodeId, "start")

    const deletePersistedSession = await requestDsrApi({
      host,
      method: "DELETE",
      url: `/api/v1/scenario-runner/sessions/${replayedSession.sessionId}`,
    })
    assert.equal(deletePersistedSession.status, 200, deletePersistedSession.body)
  } finally {
    await host.runner.close()
    await rm(directory, { recursive: true, force: true })
  }
})

test("every executable Recovery Seller scenario is exposed and runnable through the public DSR API", async () => {
  const scenarios = getRecoverySellerRunnerCatalog({ scenarioDefinitions: recoverySellerScenarioRegistry })
  const registration = {
    strategyId: "RS",
    strategyName: "Recovery Seller",
    scenarios,
  }
  const adapter = createProcessScenarioAdapter({
    strategyId: "RS",
    spawnSandboxedWorker: createNodeGuardedSimulationLauncher(),
  })
  assert.equal(adapter.simulationBoundaryVerified, true)
  assert.equal(adapter.osSandboxVerified, false)
  const host = createScenarioRunnerHost({
    adapters: [adapter],
    strategyRegistrations: [registration],
  })
  try {
    const apiRegistration = await getRecoverySellerApiRegistration({
      host,
      registration,
      scenarioCount: scenarios.length,
    })
    const executableScenarios = apiRegistration.scenarios.filter((scenario) =>
      scenario.executable === true)
    assert.ok(executableScenarios.length > 0)
    await executeRecoverySellerDsrInventory({
      host,
      registration,
      scenarios: executableScenarios,
    })
    await assertRecoverySellerDsrHistory({
      host,
      expectedRunCount: executableScenarios.length,
    })
    assertEveryRecoverySellerScenarioIsExecutable({
      scenarios: apiRegistration.scenarios,
    })
  } finally {
    await host.runner.close()
  }
})
