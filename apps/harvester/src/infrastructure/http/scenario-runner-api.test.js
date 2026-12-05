import test from "node:test"
import assert from "node:assert/strict"
import { fileURLToPath } from "node:url"
import { handleScenarioRunnerRequest } from "./scenario-runner-api.js"
import { createScenarioRunnerHost } from "./create-scenario-runner-host.js"
import { createNodeGuardedSimulationLauncher } from "../scenario-runner/create-node-guarded-simulation-launcher.js"
import { createProcessScenarioAdapter } from "../scenario-runner/create-process-scenario-adapter.js"
import { getRecoverySellerRunnerCatalog } from "../../../test/scenarios/recovery-seller/runner-adapter.js"
import { recoverySellerScenarioRegistry } from "../../../test/scenarios/recovery-seller/registry/index.js"
import { getCgConservativeScenarioRegistration } from "../../../test/scenarios/conservative/registry/dsr-catalog.js"

const TRUSTED_RESULT_WORKER_PATH = fileURLToPath(new URL(
  "../../../test/scenarios/shared/worker-fixtures/scenario-worker-result-fixture.js",
  import.meta.url,
))

function createTrustedScenarioAdapter({ strategyId }) {
  return createProcessScenarioAdapter({
    strategyId,
    workerPath: TRUSTED_RESULT_WORKER_PATH,
    spawnSandboxedWorker: createNodeGuardedSimulationLauncher(),
  })
}

function responseRecorder() {
  return {
    status: null,
    headers: null,
    body: "",
    writeHead(...argumentsList) {
      const [status, headers] = argumentsList
      this.status = status
      this.headers = headers
    },
    end(body) {
      this.body = body
    },
  }
}

function createRequest({ method,
   url,
   body = "",
   headers = {} }) {
  return {
    method,
    url,
    headers,
    async *[Symbol.asyncIterator]() {
      if (body) {
        yield Buffer.from(body)
      }
    },
  }
}

function createRunnerFake() {
  return {
    submit(input) {
      return {
        runId: "run-1",
        status: "Running",
        ...input,
      }
    },
    getRun(id) {
      return id === "run-1"
        ? {
          runId: id,
          status: "Running",
        }
        : null
    },
    listRuns() {
      return [{ runId: "run-1" }]
    },
    cancel(id) {
      return id === "run-1"
    },
  }
}

function createRecoverySellerTestRegistration({ scenarios }) {
  return {
    strategyId: "RS",
    strategyName: "Recovery Seller",
    scenarios,
  }
}

function createRecoverySellerScenarioRunnerHost() {
  const adapter = createProcessScenarioAdapter({
    strategyId: "RS",
    spawnSandboxedWorker: createNodeGuardedSimulationLauncher(),
  })
  return createScenarioRunnerHost({
    adapters: [adapter],
    strategyRegistrations: [createRecoverySellerTestRegistration({
      scenarios: getRecoverySellerRunnerCatalog({ scenarioDefinitions: recoverySellerScenarioRegistry }),
    })],
  })
}


test("generic Scenario Runner host requires explicit strategy composition", () => {
  assert.throws(
    () => createScenarioRunnerHost(),
    /requires canonical strategyRegistrations/,
  )
  assert.throws(
    () => createScenarioRunnerHost({ scenarioCatalog: [] }),
    /requires canonical strategyRegistrations/,
    "The generic host must not infer Recovery Seller or any other strategy from a legacy catalogue argument.",
  )
})

test("generic Scenario Runner host projects both supplied canonical strategy registries", async () => {
  const host = createScenarioRunnerHost({
    strategyRegistrations: [
      {
        strategyId: "RS",
        strategyName: "Recovery Seller",
        scenarios: getRecoverySellerRunnerCatalog({ scenarioDefinitions: recoverySellerScenarioRegistry }),
      },
      getCgConservativeScenarioRegistration(),
    ],
  })
  assert.deepEqual(
    host.catalog.map((strategy) => strategy.strategyId),
    ["RS", "CG-conservative"],
  )
  assert.ok(host.catalog[0].scenarios.some((scenario) => scenario.id === "RS-005-016"))
  assert.ok(host.catalog[1].scenarios.some((scenario) => scenario.id === "CON-SELL-001"))
  await host.runner.close()
})

test("Scenario Runner API exposes catalog and history through REST", async () => {
  const runner = createRunnerFake()
  let response = responseRecorder()
  const catalogRequest = createRequest({
    method: "GET",
    url: "/api/v1/scenario-runner/catalog",
  })
  await handleScenarioRunnerRequest({
    request: catalogRequest,
    response,
    pathname: "/api/v1/scenario-runner/catalog",
    runner,
    catalog: [{ id: "case" }],
  })
  assert.equal(response.status, 200)
  assert.deepEqual(JSON.parse(response.body).data, [{ id: "case" }])
  response = responseRecorder()
  await handleScenarioRunnerRequest({
    request: createRequest({
      method: "GET",
      url: "/api/v1/scenario-runner/runs",
    }),
    response,
    pathname: "/api/v1/scenario-runner/runs",
    runner,
  })
  assert.deepEqual(JSON.parse(response.body).data, [{ runId: "run-1" }])
})

test("Scenario Runner API accepts, queries and cancels a run", async () => {
  const runner = createRunnerFake()
  let response = responseRecorder()
  const body = JSON.stringify({
    strategyId: "RS",
    scenarioId: "RS-004-011",
    input: {},
  })
  await handleScenarioRunnerRequest({
    request: createRequest({
      method: "POST",
      url: "/api/v1/scenario-runner/runs",
      body,
    }),
    response,
    pathname: "/api/v1/scenario-runner/runs",
    runner,
  })
  assert.equal(response.status, 202)
  response = responseRecorder()
  await handleScenarioRunnerRequest({
    request: createRequest({
      method: "GET",
      url: "/api/v1/scenario-runner/runs/run-1",
    }),
    response,
    pathname: "/api/v1/scenario-runner/runs/run-1",
    runner,
  })
  assert.equal(JSON.parse(response.body).data.status, "Running")
  response = responseRecorder()
  await handleScenarioRunnerRequest({
    request: createRequest({
      method: "POST",
      url: "/api/v1/scenario-runner/runs/run-1/cancel",
    }),
    response,
    pathname: "/api/v1/scenario-runner/runs/run-1/cancel",
    runner,
  })
  assert.equal(JSON.parse(response.body).data.accepted, true)
})

test("Scenario Runner API rejects invalid JSON and missing run IDs", async () => {
  const runner = createRunnerFake()
  let response = responseRecorder()
  await handleScenarioRunnerRequest({
    request: createRequest({
      method: "POST",
      url: "/api/v1/scenario-runner/runs",
      body: "not json",
    }),
    response,
    pathname: "/api/v1/scenario-runner/runs",
    runner,
  })
  assert.equal(response.status, 400)
  response = responseRecorder()
  await handleScenarioRunnerRequest({
    request: createRequest({
      method: "GET",
      url: "/api/v1/scenario-runner/runs/unknown",
    }),
    response,
    pathname: "/api/v1/scenario-runner/runs/unknown",
    runner,
  })
  assert.equal(response.status, 404)
})


test("Scenario Runner API preserves explicit capacity errors", async () => {
  const runner = createRunnerFake()
  runner.submit = () => {
    throw Object.assign(new Error("Scenario Runner history capacity is occupied by active executions."), {
      status: 429,
      code: "SCENARIO_RUNNER_CAPACITY_REACHED",
    })
  }
  const response = responseRecorder()

  await handleScenarioRunnerRequest({
    request: createRequest({
      method: "POST",
      url: "/api/v1/scenario-runner/runs",
      body: JSON.stringify({
        strategyId: "RS",
        scenarioId: "scenario",
      }),
    }),
    response,
    pathname: "/api/v1/scenario-runner/runs",
    runner,
  })

  assert.equal(response.status, 429,
    "The API must preserve the runner's retryable capacity status.")
  assert.equal(JSON.parse(response.body).error.code, "SCENARIO_RUNNER_CAPACITY_REACHED",
    "The API must preserve the stable capacity error code.")
})

test("host exposes canonical scenarios only when a factory-verified strategy adapter is registered", async () => {
  const host = createRecoverySellerScenarioRunnerHost()
  const scenario = host.catalog.find((strategy) => strategy.strategyId === "RS")
    .scenarios.find((item) => item.executable === true)

  assert.ok(scenario, "The canonical catalogue must contain a source-approved executable scenario.")
  assert.equal(scenario.executionStatus, "EXECUTABLE")
  await host.runner.close()
})


test("host blocks live and unverified adapters even when a scenario is source-approved", () => {
  const scenarioCatalog = [{
    id: "RS-SIM-SECURITY",
    name: "Simulation isolation gate",
    layer: "application",
    status: "TEST-MAPPED",
    executionStatus: "EXECUTABLE",
    executable: true,
    inputSchema: {
      type: "object",
      required: [],
      additionalProperties: false,
      properties: {},
    },
    input: {},
  }]
  const adapterBase = {
    strategyId: "RS",
    execute: async () => ({ output: {} }),
    cancel: async () => true,
  }
  const unsafeAdapters = [
    {
      ...adapterBase,
      executionMode: "live",
      osSandboxVerified: true,
    },
    {
      ...adapterBase,
      executionMode: "simulation-only",
      osSandboxVerified: false,
    },
    {
      ...adapterBase,
      osSandboxVerified: true,
    },
  ]
  for (const adapter of unsafeAdapters) {
    const host = createScenarioRunnerHost({
      adapters: [adapter],
      strategyRegistrations: [createRecoverySellerTestRegistration({ scenarios: scenarioCatalog })],
    })
    const [scenario] = host.catalog[0].scenarios
    assert.equal(scenario.executable, false,
      "A live, unverified or undeclared adapter must not make a scenario executable.")
    assert.equal(scenario.executionStatus, "BLOCKED")
    if (adapter.osSandboxVerified === false) {
      assert.ok(scenario.readinessReasons.some((reason) => reason.includes("trusted process-adapter factory")))
    }
    assert.equal(host.runner.submit({
      strategyId: "RS",
      scenarioId: scenario.id,
      input: {},
    }).status, "Blocked")
  }
})

test("host validates executable scenario input before the adapter receives it", async () => {
  const host = createScenarioRunnerHost({
    adapters: [createTrustedScenarioAdapter({ strategyId: "RS" })],
    strategyRegistrations: [createRecoverySellerTestRegistration({ scenarios: [{
      id: "RS-SIM-INPUT",
      name: "Validated simulation input",
      layer: "application",
      status: "TEST-MAPPED",
      executionStatus: "EXECUTABLE",
      executable: true,
      inputSchema: {
        type: "object",
        required: ["minProfit"],
        additionalProperties: false,
        properties: {
          minProfit: {
            type: "string",
            pattern: "^[0-9]+(?:[.][0-9]+)?$",
          },
        },
      },
      input: {
        minProfit: "0.01",
      },
    }] })],
  })
  const response = responseRecorder()

  await handleScenarioRunnerRequest({
    request: createRequest({
      method: "POST",
      url: "/api/v1/scenario-runner/runs",
      body: JSON.stringify({
        strategyId: "RS",
        scenarioId: "RS-SIM-INPUT",
        input: {
          minProfit: "-1",
          extra: true,
        },
      }),
    }),
    response,
    pathname: "/api/v1/scenario-runner/runs",
    runner: host.runner,
  })

  assert.equal(response.status, 400,
    "The API must reject invalid input using the server-owned scenario schema.")
  assert.equal(JSON.parse(response.body).error.code, "SCENARIO_RUNNER_INPUT_INVALID")
})

test("host blocks source-approved scenarios with invalid input schemas", () => {
  const host = createScenarioRunnerHost({
    adapters: [{
      strategyId: "RS",
      execute: async () => ({ output: "must not execute" }),
      cancel: async () => true,
    }],
    strategyRegistrations: [createRecoverySellerTestRegistration({ scenarios: [{
      id: "RS-SIM-BAD-SCHEMA",
      name: "Invalid schema",
      layer: "application",
      status: "TEST-MAPPED",
      executionStatus: "EXECUTABLE",
      executable: true,
      inputSchema: {
        type: "object",
        required: [],
        additionalProperties: false,
        properties: {
          value: {
            type: "string",
            pattern: "[",
          },
        },
      },
    }] })],
  })
  const [scenario] = host.catalog[0].scenarios

  assert.equal(scenario.executable, false,
    "A source-approved mapping with an invalid schema must remain blocked.")
  assert.equal(scenario.executionStatus, "BLOCKED")
})

test("host blocks an executable source mapping when its strategy adapter is absent", () => {
  const host = createScenarioRunnerHost({
    strategyRegistrations: [createRecoverySellerTestRegistration({ scenarios: [{
      id: "RS-SIM-002",
      name: "Adapter missing",
      layer: "application",
      status: "TEST-MAPPED",
      executionStatus: "EXECUTABLE",
      executable: true,
      input: {},
    }] })],
  })
  const [scenario] = host.catalog[0].scenarios

  assert.equal(scenario.executable, false,
    "A source mapping cannot be advertised executable without a registered adapter.")
  assert.equal(scenario.executionStatus, "BLOCKED")
  const run = host.runner.submit({
    strategyId: "RS",
    scenarioId: scenario.id,
    input: {},
  })
  assert.equal(run.status, "Blocked")
})

test("host exposes the canonical profitability domain scenario through DSR", async () => {
  const host = createRecoverySellerScenarioRunnerHost()
  const scenario = host.catalog.find((strategy) => strategy.strategyId === "RS")
    .scenarios.find((item) => item.id === "RS-004-011")
  assert.equal(scenario.executable, true,
    "The canonical profitability scenario must be launchable through the public DSR contract.")
  assert.equal(scenario.status, "TEST-MAPPED",
    "DSR execution must preserve the canonical scenario coverage status.")
  assert.equal(scenario.executionStatus, "EXECUTABLE",
    "The production profitability function must be registered as the scenario executor.")
  const accepted = host.runner.submit({
    strategyId: "RS",
    scenarioId: scenario.id,
    input: scenario.defaultInput,
  })
  assert.ok(["Starting", "Running", "Completed"].includes(accepted.status),
    "The host must accept and start the canonical profitability scenario.")
  const completed = await host.runner.waitForRun(accepted.runId)
  assert.equal(completed.status, "Completed",
    "The real production profitability scenario must complete through DSR.")
  assert.equal(completed.output.passed, true,
    "The production profitability result must match the independent scenario oracle.")
})
test("host discovers strategy registrations without an RS-specific catalog branch", async () => {
  const scenario = {
    id: "GRID-SIM-001",
    name: "Grid simulation",
    layer: "application",
    status: "TEST-MAPPED",
    executionStatus: "EXECUTABLE",
    executable: true,
    inputSchema: {
      type: "object",
      required: [],
      additionalProperties: false,
      properties: {},
    },
    input: {},
  }
  const adapter = createTrustedScenarioAdapter({ strategyId: "GRID" })
  const host = createScenarioRunnerHost({
    adapters: [adapter],
    strategyRegistrations: [{
      strategyId: "GRID",
      strategyName: "Grid Strategy",
      scenarios: [scenario],
    }],
  })

  assert.deepEqual(host.catalog.map((strategy) => strategy.strategyId), ["GRID"],
    "the host catalog must be derived from strategy registrations, not hardcoded to Recovery Seller")
  const [registeredStrategy] = host.catalog
  assert.equal(registeredStrategy.strategyName, "Grid Strategy")
  assert.equal(registeredStrategy.scenarios[0].executable, true)
  const accepted = host.runner.submit({
    strategyId: "GRID",
    scenarioId: scenario.id,
    input: {},
  })
  const completed = await host.runner.waitForRun(accepted.runId)
  assert.equal(completed.status, "Completed")
  assert.deepEqual(completed.output, {
    output: {
      source: "original",
      strategy: "GRID",
    },
  })
})



test("host rejects duplicate scenario IDs within a strategy registration", () => {
  const scenario = {
    id: "GRID-SIM-001",
    name: "Grid simulation",
  }
  assert.throws(() => createScenarioRunnerHost({
    strategyRegistrations: [{
      strategyId: "GRID",
      strategyName: "Grid Strategy",
      scenarios: [scenario, scenario],
    }],
  }), /duplicate scenario/i)
})

test("host snapshots and freezes scenario definitions", () => {
  const scenario = {
    id: "GRID-SIM-002",
    name: "Grid immutable input",
    layer: "application",
    status: "TEST-MAPPED",
    executionStatus: "EXECUTABLE",
    executable: true,
    inputSchema: {
      type: "object",
      required: ["amount"],
      additionalProperties: false,
      properties: {
        amount: {
          type: "string",
          pattern: "^[0-9]+$",
        },
      },
    },
    input: {
      amount: "1",
    },
  }
  const host = createScenarioRunnerHost({
    strategyRegistrations: [{
      strategyId: "GRID",
      strategyName: "Grid Strategy",
      scenarios: [scenario],
    }],
  })

  scenario.inputSchema.properties.amount.type = "boolean"
  scenario.input.amount = "999"
  const [catalogScenario] = host.catalog[0].scenarios
  assert.equal(catalogScenario.inputSchema.properties.amount.type, "string")
  assert.equal(catalogScenario.defaultInput.amount, "1")
  assert.equal(Object.isFrozen(catalogScenario.inputSchema.properties.amount), true)
  assert.equal(Object.isFrozen(catalogScenario.defaultInput), true)
})

test("factory-created scenario adapters are immutable and retain their verified execution boundary", async () => {
  const adapter = createTrustedScenarioAdapter({ strategyId: "GRID" })
  assert.equal(Object.isFrozen(adapter), true,
    "The trusted process adapter must not permit post-registration capability mutation.")
  const host = createScenarioRunnerHost({
    adapters: [adapter],
    strategyRegistrations: [{
      strategyId: "GRID",
      strategyName: "Grid Strategy",
      scenarios: [{
        id: "GRID-SIM-003",
        name: "Grid adapter snapshot",
        layer: "application",
        status: "TEST-MAPPED",
        executionStatus: "EXECUTABLE",
        executable: true,
        inputSchema: {
          type: "object",
          required: [],
          additionalProperties: false,
          properties: {},
        },
        input: {},
      }],
    }],
  })
  const accepted = host.runner.submit({
    strategyId: "GRID",
    scenarioId: "GRID-SIM-003",
    input: {},
  })
  const completed = await host.runner.waitForRun(accepted.runId)
  assert.equal(completed.status, "Completed")
  assert.deepEqual(completed.output, {
    output: {
      source: "original",
      strategy: "GRID",
    },
  })
})

test("Scenario Runner API rejects untrusted browser origins before accepting a run", async () => {
  let submissions = 0
  const runner = createRunnerFake()
  runner.submit = (input) => {
    submissions += 1
    return {
      runId: "run-forbidden-origin",
      status: "Running",
      ...input,
    }
  }
  const response = responseRecorder()

  await handleScenarioRunnerRequest({
    request: createRequest({
      method: "POST",
      url: "/api/v1/scenario-runner/runs",
      body: JSON.stringify({
        strategyId: "RS",
        scenarioId: "RS-004-011",
        input: {},
      }),
      headers: {
        origin: "https://attacker.example",
      },
    }),
    response,
    pathname: "/api/v1/scenario-runner/runs",
    runner,
  })

  assert.equal(response.status, 403,
    "an untrusted browser origin must be rejected even when the API is loopback-only")
  assert.equal(JSON.parse(response.body).error.code, "SCENARIO_RUNNER_ORIGIN_FORBIDDEN",
    "the API must return a stable origin-policy error")
  assert.equal(submissions, 0,
    "a cross-origin browser request must not enqueue scenario execution")
})

test("Scenario Runner API accepts Dashboard origins on arbitrary loopback development ports", async () => {
  for (const origin of ["http://127.0.0.1:4317", "http://localhost:4317"]) {
    const response = responseRecorder()
    await handleScenarioRunnerRequest({
      request: createRequest({
        method: "GET",
        url: "/api/v1/scenario-runner/catalog",
        headers: { origin },
      }),
      response,
      pathname: "/api/v1/scenario-runner/catalog",
      runner: createRunnerFake(),
      catalog: [],
    })

    assert.equal(response.status, 200, `Dashboard origin ${origin} must be accepted.`)
    assert.equal(response.headers["Access-Control-Allow-Origin"], origin,
      "The API must echo only the validated loopback origin.")
    assert.equal(response.headers.Vary, "Origin",
      "Origin-specific CORS responses must not be cached across browser origins.")
  }
})

test("Scenario Runner API sanitizes unexpected internal failures as server errors", async () => {
  const runner = createRunnerFake()
  runner.submit = () => {
    throw new Error("internal worker path /srv/private/scenario-worker.js")
  }
  const response = responseRecorder()
  const loggedErrors = []

  await handleScenarioRunnerRequest({
    request: createRequest({
      method: "POST",
      url: "/api/v1/scenario-runner/runs",
      body: JSON.stringify({
        strategyId: "RS",
        scenarioId: "scenario",
        input: {},
      }),
    }),
    response,
    pathname: "/api/v1/scenario-runner/runs",
    runner,
    logger: {
      error: (entry) => loggedErrors.push(entry),
    },
  })

  const body = JSON.parse(response.body)
  assert.equal(response.status, 500,
    "Unexpected runner failures must be reported as server errors, not invalid client requests.")
  assert.equal(body.error.code, "SCENARIO_RUNNER_INTERNAL_ERROR")
  assert.equal(body.error.message, "Scenario Runner request failed.")
  assert.equal(response.body.includes("/srv/private"), false,
    "Internal paths and error details must not be exposed to browser clients.")
  assert.equal(loggedErrors.length, 1,
    "Unexpected failures must remain observable to the server operator.")
  assert.equal(loggedErrors[0].message, "Scenario Runner API request failed")
  assert.equal(Object.hasOwn(loggedErrors[0], "errorMessage"), false,
    "Internal error messages must not be copied into structured API logs.")
})

test("Scenario Runner API identifies malformed runner submissions as client errors", async () => {
  const host = createRecoverySellerScenarioRunnerHost()
  const response = responseRecorder()

  await handleScenarioRunnerRequest({
    request: createRequest({
      method: "POST",
      url: "/api/v1/scenario-runner/runs",
      body: JSON.stringify({
        input: {},
      }),
    }),
    response,
    pathname: "/api/v1/scenario-runner/runs",
    runner: host.runner,
  })

  assert.equal(response.status, 400,
    "A malformed strategy/scenario submission must remain a client error.")
  assert.equal(JSON.parse(response.body).error.code, "SCENARIO_RUNNER_SUBMISSION_INVALID")
})


test("Scenario Runner API exposes original-revision replay as a run command", async () => {
  const runner = createRunnerFake()
  let replayedRunId
  runner.replay = (runId) => {
    replayedRunId = runId
    return {
      runId: "run-2",
      replayOfRunId: runId,
      status: "Starting",
      sourceRevision: "a".repeat(40),
    }
  }
  const response = responseRecorder()

  await handleScenarioRunnerRequest({
    request: createRequest({
      method: "POST",
      url: "/api/v1/scenario-runner/runs/run-1/replay",
    }),
    response,
    pathname: "/api/v1/scenario-runner/runs/run-1/replay",
    runner,
  })

  assert.equal(response.status, 202,
    "The API must accept a replay when the runner starts a same-revision execution.")
  assert.equal(replayedRunId, "run-1",
    "The API must pass the original run identity to the runner replay use case.")
  assert.equal(JSON.parse(response.body).data.replayOfRunId, "run-1",
    "The response must identify the original run so clients can navigate replay provenance.")
})

function createWorkspaceGraphFake({ calls }) {
  return {
    listGraphs: async () => [{ graphId: "graph-1" }],
    getGraph: async ({ graphId }) => ({ graphId }),
    saveGraph: async (graph) => {
      calls.push({
        operation: "saveGraph",
        graph,
      })
      return {
        graphId: graph.graphId ?? "graph-1",
        ...graph,
      }
    },
    deleteGraph: async ({ graphId }) => {
      calls.push({
        operation: "deleteGraph",
        graphId,
      })
      return true
    },
  }
}

function createWorkspaceProfileFake({ calls }) {
  return {
    listProfiles: async () => [{
      profileId: "profile-1",
      name: "Market tick",
    }],
    getProfile: async ({ profileId }) => ({
      profileId,
      name: "Market tick",
    }),
    saveProfile: async (profile) => {
      calls.push({
        operation: "saveProfile",
        profile,
      })
      return {
        ...profile,
        profileId: profile.profileId ?? "profile-1",
      }
    },
    deleteProfile: async ({ profileId }) => {
      calls.push({
        operation: "deleteProfile",
        profileId,
      })
      return true
    },
  }
}

function createWorkspaceSessionFake({ calls }) {
  return {
    listSessions: async () => [{
      sessionId: "session-1",
      status: "PAUSED",
    }],
    createSession: async (input) => {
      calls.push({
        operation: "createSession",
        input,
      })
      return {
        sessionId: "session-1",
        status: "READY",
        ...input,
      }
    },
    createSessionFromProfile: async ({ profileId }) => ({
      sessionId: "session-from-profile",
      profileId,
      status: "PAUSED",
    }),
    getSession: async ({ sessionId }) => ({
      sessionId,
      status: "PAUSED",
    }),
    stepSession: async (input) => {
      calls.push({
        operation: "stepSession",
        input,
      })
      return {
        sessionId: input.sessionId,
        status: "PAUSED",
        currentNodeId: "checkpoint",
      }
    },
    resetSession: async ({ sessionId }) => ({
      sessionId,
      status: "READY",
    }),
    cancelSession: async ({ sessionId }) => ({
      sessionId,
      status: "CANCELLED",
    }),
    deleteSession: async ({ sessionId }) => {
      calls.push({
        operation: "deleteSession",
        sessionId,
      })
      return true
    },
  }
}

function createWorkspaceFake({ calls }) {
  return {
    ...createWorkspaceGraphFake({ calls }),
    ...createWorkspaceProfileFake({ calls }),
    ...createWorkspaceSessionFake({ calls }),
  }
}

function createWorkspaceRequestSender({ workspace }) {
  const runner = createRunnerFake()
  return async function send({ method,
     pathname,
     body }) {
    const response = responseRecorder()
    await handleScenarioRunnerRequest({
      request: createRequest({
        method,
        url: pathname,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
      response,
      pathname,
      runner,
      workspace,
    })
    return response
  }
}

test("Scenario Runner API exposes persistent profile list, save and delete routes", async () => {
  const calls = []
  const send = createWorkspaceRequestSender({
    workspace: createWorkspaceFake({ calls }),
  })
  const listed = await send({
    method: "GET",
    pathname: "/api/v1/scenario-runner/profiles",
  })
  assert.equal(JSON.parse(listed.body).data[0].profileId, "profile-1")
  const saved = await send({
    method: "POST",
    pathname: "/api/v1/scenario-runner/profiles",
    body: {
      name: "Market tick",
      strategyId: "opaque",
      scenarioId: "graph",
      input: {},
      replaySequence: [],
    },
  })
  assert.equal(saved.status, 201)
  assert.equal(calls[0].operation, "saveProfile")
  const deleted = await send({
    method: "DELETE",
    pathname: "/api/v1/scenario-runner/profiles/profile-1",
  })
  assert.equal(deleted.status, 200)
  assert.equal(JSON.parse(deleted.body).data.deleted, true)
})

test("Scenario Runner API creates sessions from profiles and lists persisted sessions", async () => {
  const send = createWorkspaceRequestSender({
    workspace: createWorkspaceFake({ calls: [] }),
  })
  const restored = await send({
    method: "POST",
    pathname: "/api/v1/scenario-runner/sessions/from-profile",
    body: { profileId: "profile-1" },
  })
  assert.equal(restored.status, 201)
  assert.equal(JSON.parse(restored.body).data.profileId, "profile-1")
  const created = await send({
    method: "POST",
    pathname: "/api/v1/scenario-runner/sessions",
    body: {
      strategyId: "opaque",
      scenarioId: "graph",
      input: {},
    },
  })
  assert.equal(created.status, 201)
  assert.equal(JSON.parse(created.body).data.sessionId, "session-1")
  const listed = await send({
    method: "GET",
    pathname: "/api/v1/scenario-runner/sessions",
  })
  assert.equal(JSON.parse(listed.body).data[0].sessionId, "session-1")
  const restoredSession = await send({
    method: "GET",
    pathname: "/api/v1/scenario-runner/sessions/session-1",
  })
  assert.equal(JSON.parse(restoredSession.body).data.status, "PAUSED")
})

test("Scenario Runner API steps, resets, cancels and deletes persistent graph sessions", async () => {
  const calls = []
  const send = createWorkspaceRequestSender({
    workspace: createWorkspaceFake({ calls }),
  })
  const stepped = await send({
    method: "POST",
    pathname: "/api/v1/scenario-runner/sessions/session-1/steps",
    body: {
      sessionId: "forged-session",
      transitionId: "advance",
      event: { type: "MARKET_TICK" },
    },
  })
  assert.equal(stepped.status, 200)
  assert.equal(JSON.parse(stepped.body).data.currentNodeId, "checkpoint")
  assert.equal(calls[0].input.sessionId, "session-1")
  const reset = await send({
    method: "POST",
    pathname: "/api/v1/scenario-runner/sessions/session-1/reset",
  })
  assert.equal(JSON.parse(reset.body).data.status, "READY")
  const cancelled = await send({
    method: "POST",
    pathname: "/api/v1/scenario-runner/sessions/session-1/cancel",
  })
  assert.equal(JSON.parse(cancelled.body).data.status, "CANCELLED")
  const deleted = await send({
    method: "DELETE",
    pathname: "/api/v1/scenario-runner/sessions/session-1",
  })
  assert.equal(deleted.status, 200)
  assert.equal(JSON.parse(deleted.body).data.deleted, true)
  assert.equal(calls.at(-1).operation, "deleteSession")
})

test("Scenario Runner API fails closed when persistent DSR workspace is unavailable", async () => {
  const response = responseRecorder()
  await handleScenarioRunnerRequest({
    request: createRequest({
      method: "GET",
      url: "/api/v1/scenario-runner/sessions",
    }),
    response,
    pathname: "/api/v1/scenario-runner/sessions",
    runner: createRunnerFake(),
  })
  assert.equal(response.status, 503)
  assert.equal(JSON.parse(response.body).error.code, "SCENARIO_WORKSPACE_UNAVAILABLE")
})

test("Scenario Runner API reports an exact-revision replay block as a conflict", async () => {
  const runner = createRunnerFake()
  runner.replay = (runId) => ({
    runId: "run-replay-blocked",
    replayOfRunId: runId,
    status: "Blocked",
    diagnostics: ["Exact replay is blocked because the source revision is unknown."],
  })
  const response = responseRecorder()

  await handleScenarioRunnerRequest({
    request: createRequest({
      method: "POST",
      url: "/api/v1/scenario-runner/runs/run-1/replay",
    }),
    response,
    pathname: "/api/v1/scenario-runner/runs/run-1/replay",
    runner,
  })

  assert.equal(response.status, 409,
    "A replay that cannot prove exact source identity must be a conflict, not an accepted execution.")
  assert.equal(JSON.parse(response.body).data.status, "Blocked",
    "The API must return the authoritative blocked replay record and diagnostic.")
})
