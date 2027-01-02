import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { resolve } from "node:path"
import test from "node:test"
import { setTimeout as delay } from "node:timers/promises"
import { EventBus } from "@coinzilla/event-bus"
import {
  Asset,
  CanonicalOrder,
  Commission,
  Fill,
  Market,
  Money,
  Quantity,
} from "@coinzilla/entities"
import { startTradingHistoryApi } from "./start-trading-history-api.js"
import { createLedgerExecutionRepository } from "../../ledger/infrastructure/ledger-execution-repository.js"
import { createLedgerHistoryRepositories } from "../../ledger/infrastructure/ledger-history-repositories.js"
import { createLedgerPositionRepository } from "../../ledger/infrastructure/ledger-position-repository.js"
import { createScenarioRunnerHost } from "../../infrastructure/http/create-scenario-runner-host.js"
import { createNodeGuardedSimulationLauncher } from "../../infrastructure/scenario-runner/create-node-guarded-simulation-launcher.js"

const SCENARIO_RUN_STATUS_POLL_INTERVAL_MS = 20
const SCENARIO_RUN_STATUS_POLL_ATTEMPTS = 500
const MAX_STORED_SCENARIO_RUNS = 100
import { createProcessScenarioAdapter } from "../../infrastructure/scenario-runner/create-process-scenario-adapter.js"
import { getLegacyPositionReducerRunnerCatalog } from "../../../test/scenarios/legacy-position-reducer/runner-adapter.js"
import { legacyPositionReducerScenarioRegistry } from "../../../test/scenarios/legacy-position-reducer/registry/index.js"
import { createScenarioGraphExecutionPayload } from "../../../test/scenarios/shared/create-scenario-graph-execution-payload.js"

const API_TOKEN = "test-token-with-more-than-thirty-two-characters"

function createDatabase() {
  let closeCalls = 0
  return {
    get closeCalls() {
      return closeCalls
    },
    prepare() {
      return {
        get: () => ({ total: 0 }),
      }
    },
    async close() {
      closeCalls += 1
    },
  }
}

async function startApiForScenarioPlatform({ platform, nodeEnvironment }) {
  const eventBus = new EventBus()
  let serverInput
  const service = await startTradingHistoryApi({
    database: createDatabase(),
    eventBus,
    platform,
    env: {
      TRADING_MODE: "testnet",
      NODE_ENV: nodeEnvironment,
    },
    logger: {
      info() {},
    },
    startServer: async (input) => {
      serverInput = input
      return {
        address: {
          address: "127.0.0.1",
          port: 4201,
        },
        close: async () => {},
      }
    },
  })
  return {
    eventBus,
    service,
    serverInput,
  }
}

test("keeps Scenario Runner unavailable on unsupported host platforms", async () => {
  const { eventBus, service, serverInput } = await startApiForScenarioPlatform({
    platform: "darwin",
    nodeEnvironment: "production",
  })
  const scenarios = serverInput.scenarioRunnerCatalog
    .flatMap((registration) => registration.scenarios)
  assert.ok(scenarios.length > 0)
  assert.ok(scenarios.every((scenario) => scenario.executable === false),
    "Unsupported platforms must not expose executable scenarios without a verified OS sandbox.")
  await service.close()
  await eventBus.close()
})

test("keeps Windows production HSR unavailable without a verified OS sandbox", async () => {
  const scenarioDefinition = getLegacyPositionReducerRunnerCatalog({ scenarioDefinitions: legacyPositionReducerScenarioRegistry }).find((scenario) => scenario.executable)
  assert.ok(scenarioDefinition, "The canonical LPR catalogue must contain executable scenarios.")

  const { eventBus, service, serverInput } = await startApiForScenarioPlatform({
    platform: "win32",
    nodeEnvironment: "production",
  })
  try {
    const registration = serverInput.scenarioRunnerCatalog.find((item) => item.strategyId === "legacy-position-reducer")
    const scenario = registration.scenarios.find((item) => item.id === scenarioDefinition.id)
    assert.equal(scenario.executable, false,
      "Production Windows must not fall back to the Node guarded-simulation launcher.")
    assert.equal(scenario.executionStatus, "BLOCKED")
    assert.ok(scenario.readinessReasons.some((reason) => /OS sandbox|production/i.test(reason)),
      "The unavailable reason must identify the missing production OS sandbox.")
    const blockedRun = serverInput.scenarioRunner.submit({
      strategyId: "legacy-position-reducer",
      scenarioId: scenario.id,
      input: scenario.defaultInput,
    })
    assert.equal(blockedRun.status, "Blocked",
      "Production Windows must fail closed rather than execute without OS isolation.")
  } finally {
    await service.close()
    await eventBus.close()
  }
})

test("allows the Node guarded-simulation launcher only for non-production Windows HSR", async () => {
  const scenarioDefinition = getLegacyPositionReducerRunnerCatalog({ scenarioDefinitions: legacyPositionReducerScenarioRegistry }).find((scenario) => scenario.executable)
  assert.ok(scenarioDefinition, "The canonical LPR catalogue must contain executable scenarios.")

  const { eventBus, service, serverInput } = await startApiForScenarioPlatform({
    platform: "win32",
    nodeEnvironment: "development",
  })
  try {
    const registration = serverInput.scenarioRunnerCatalog.find((item) => item.strategyId === "legacy-position-reducer")
    const scenario = registration.scenarios.find((item) => item.id === scenarioDefinition.id)
    assert.equal(scenario.executable, true,
      "Development Windows may use the guarded simulation launcher for local scenario execution.")
    assert.equal(scenario.executionStatus, "EXECUTABLE")
  } finally {
    await service.close()
    await eventBus.close()
  }
})

function assertDsrReadOnlyComposition({ serverInput }) {
  assert.equal(serverInput.scenarioWorkspace, undefined,
    "The initial DSR delivery must not expose persistent graph sessions or profiles.")
  const graphScenario = serverInput.scenarioRunnerCatalog
    .flatMap((registration) => registration.scenarios)
    .find((scenario) => scenario.id === "RS-RUNTIME-GRAPH-001")
  assert.ok(graphScenario?.graph)
  assert.ok(graphScenario?.given, "DSR must expose the canonical Given state for review.")
  assert.ok(graphScenario?.when, "DSR must expose the canonical ordered When steps for review.")
  assert.ok(graphScenario?.then, "DSR must expose the canonical Then outcome for review.")
  const assertSandboxReadiness = (scenario) => {
    assert.equal(
      scenario.executionStatus,
      scenario.executable ? "EXECUTABLE" : "BLOCKED",
      "Published execution status must agree with the executable flag.",
    )
    const hasSandboxBlocker = scenario.readinessReasons.some((reason) => /sandbox/i.test(reason))
    assert.equal(
      hasSandboxBlocker,
      !scenario.executable,
      "A blocked production scenario must explain its sandbox requirement.",
    )
    if (process.platform === "win32") {
      assert.equal(scenario.executable, true,
        "Windows development DSR must expose the guarded simulation executor.")
    }
  }
  assertSandboxReadiness(graphScenario)
  const lprRegistration = serverInput.scenarioRunnerCatalog.find((strategy) => strategy.strategyId === "legacy-position-reducer")
  assert.ok(lprRegistration)
  const runtimeScenario = lprRegistration.scenarios.find((scenario) =>
    scenario.id === "RS-RUNTIME-SELL-SUBMISSION-001")
  assertSandboxReadiness(runtimeScenario)
  if (!runtimeScenario.executable) {
    const blockedRun = serverInput.scenarioRunner.submit({
      strategyId: "legacy-position-reducer",
      scenarioId: runtimeScenario.id,
      input: runtimeScenario.defaultInput,
    })
    assert.equal(blockedRun.status, "Blocked")
  }
}


test("starts the API over Harvester's already-open relational database without owning that database", async () => {
  const database = createDatabase()
  let serverInput
  let serverCloseCalls = 0
  const eventBus = new EventBus()
  const service = await startTradingHistoryApi({
    database,
    eventBus,
    env: {
      TRADING_MODE: "testnet",
      HARVESTER_API_TOKEN: API_TOKEN,
      HARVESTER_API_PORT: "0",
    },
    logger: {
      info() {},
    },
    startServer: async (input) => {
      serverInput = input
      return {
        address: {
          address: "127.0.0.1",
          port: 4201,
        },
        close: async () => {
          serverCloseCalls += 1
        },
      }
    },
  })

  assert.equal(serverInput.environment, "testnet", "The API must report the environment selected by Harvester.")
  assert.equal(serverInput.eventBus, eventBus, "The WebSocket endpoint must share Harvester's EventBus.")
  assert.equal(serverInput.queries.getSummary().ok, true, "The query facade must be composed over the supplied relational connection.")
  assert.deepEqual(service.address, {
    address: "127.0.0.1",
    port: 4201,
  }, "The service must expose the HTTP listener address for process diagnostics.")
  assertDsrReadOnlyComposition({ serverInput })
  await service.close()
  assert.equal(serverCloseCalls, 1, "The service must close its HTTP listener.")
  assert.equal(database.closeCalls, 0, "The API lifecycle must not close the database connection owned by Harvester.")
  await eventBus.close()
})

function createBinanceMergeRuntimePort() {
  return {
    providerType: "binance",
    providerInstanceId: "binance-testnet",
    accountId: "primary",
    environment: "testnet",
    getExchangeMarkets: async () => ({
      ok: true,
      data: [{ symbol: "BTCUSDT" }],
    }),
    getManualOpenOrders: async () => ({
      ok: true,
      data: [],
    }),
    getManualOrder: async () => ({
      ok: true,
      data: null,
    }),
    getManualMarketRules: async () => ({
      ok: true,
      data: {},
    }),
    getOpenOrders: async () => ({
      ok: true,
      data: [],
    }),
    getOrderPriceBounds: async ({ symbol, side }) => ({
      ok: true,
      data: {
        status: "NOT_APPLICABLE",
        symbol,
        side,
      },
    }),
    cancelOrder: async () => ({
      ok: true,
      mutationOutcome: "CONFIRMED",
    }),
    placeOrder: async () => ({
      ok: true,
      mutationOutcome: "CONFIRMED",
    }),
    isMutationReady: () => true,
  }
}

async function startApiWithBinanceMergeConsole({ eventBus, mergePort }) {
  let serverInput
  const service = await startTradingHistoryApi({
    database: createDatabase(),
    eventBus,
    runtime: {
      providerType: "binance",
      getTradingConsoleMergePort: () => mergePort,
    },
    env: {
      TRADING_MODE: "testnet",
      BINANCE_TRADING_CONSOLE_ALLOW_ORDER_MUTATIONS: "true",
    },
    logger: {
      debug() {},
      info() {},
      warn() {},
    },
    startServer: async input => {
      serverInput = input
      return {
        address: {
          address: "127.0.0.1",
          port: 4201,
        },
        close: async () => {},
      }
    },
  })
  return {
    service,
    serverInput,
  }
}

test("registers the Binance Spot merge console over the active account-scoped runtime port", async () => {
  const eventBus = new EventBus()
  const mergePort = createBinanceMergeRuntimePort()
  const { service, serverInput } = await startApiWithBinanceMergeConsole({
    eventBus,
    mergePort,
  })
  const console = serverInput.tradingConsoles["binance:spot"]
  assert.equal(console.available, true)
  assert.deepEqual(console.getStatus(), {
    available: true,
    provider: "binance",
    marketType: "spot",
    environment: "testnet",
    providerInstanceId: "binance-testnet",
    accountId: "primary",
    userDataReady: true,
    orderMutationAuthorized: true,
    orderMutationState: "READY",
  })
  const workspace = await console.getWorkspace({
    symbol: "BTCUSDT",
  })
  assert.equal(workspace.ok, true)
  assert.equal(workspace.data.provider, "binance")
  assert.equal(workspace.data.marketType, "spot")
  assert.equal(workspace.data.mergeAvailable, true)
  assert.equal(workspace.data.data.markets.data[0].symbol, "BTCUSDT")
  await service.close()
  await eventBus.close()
})

test("rejects API startup when the Harvester EventBus dependency is unavailable", async () => {
  await assert.rejects(
    startTradingHistoryApi({
      database: createDatabase(),
      eventBus: null,
      env: {
        TRADING_MODE: "testnet",
      },
      startServer: async () => {
        throw new Error("The API listener must not open without an EventBus.")
      },
    }),
    (error) => error.code === "HARVESTER_TRADING_HISTORY_API_EVENT_BUS_UNAVAILABLE",
  )
})

test("rejects invalid API configuration before opening the HTTP listener", async () => {
  const invalidConfigurations = [
    {
      name: "environment",
      env: {
        TRADING_MODE: "sandbox",
      },
    },
    {
      name: "port",
      env: {
        TRADING_MODE: "testnet",
        HARVESTER_API_PORT: "65536",
      },
    },
  ]
  const eventBus = new EventBus()

  try {
    for (const configuration of invalidConfigurations) {
      await assert.rejects(
        () => startTradingHistoryApi({
          database: createDatabase(),
          eventBus,
          env: configuration.env,
          startServer: async () => {
            throw new Error("Invalid configuration must be rejected before binding.")
          },
        }),
        (error) => error.code === "HARVESTER_TRADING_HISTORY_API_CONFIGURATION_INVALID",
        `The API must reject invalid ${configuration.name} configuration.`,
      )
    }
  } finally {
    await eventBus.close()
  }
})

test("preserves the HTTP startup error without closing Harvester's shared database", async () => {
  const database = createDatabase()
  const eventBus = new EventBus()
  const startupFailure = new Error("simulated HTTP bind failure")

  await assert.rejects(
    () => startTradingHistoryApi({
      database,
      eventBus,
      env: {
        TRADING_MODE: "testnet",
        HARVESTER_API_TOKEN: API_TOKEN,
      },
      startServer: async () => {
        throw startupFailure
      },
    }),
    (error) => error === startupFailure,
    "The original HTTP startup failure must remain available to Harvester diagnostics.",
  )
  assert.equal(database.closeCalls, 0, "A failed optional API startup must not close Harvester's database.")
  await eventBus.close()
})


test("records the exact build revision on Scenario Runner records", async () => {
  const database = createDatabase()
  const eventBus = new EventBus()
  let serverInput
  const sourceRevision = "b".repeat(40)
  const service = await startTradingHistoryApi({
    database,
    eventBus,
    env: {
      TRADING_MODE: "testnet",
      COINZILLA_SOURCE_REVISION: sourceRevision,
    },
    logger: {
      info() {},
    },
    startServer: async (input) => {
      serverInput = input
      return {
        address: {
          address: "127.0.0.1",
          port: 4201,
        },
        close: async () => {},
      }
    },
  })

  const blocked = serverInput.scenarioRunner.submit({
    strategyId: "legacy-position-reducer",
    scenarioId: "not-registered",
    input: {},
  })

  assert.equal(blocked.sourceRevision, sourceRevision,
    "The API composition root must stamp every run with the exact source revision supplied by the deployment.")
  await service.close()
  await eventBus.close()
})


test("falls back to checked-out source provenance when configured build metadata is invalid", async () => {
  const repositoryHead = execFileSync("git", [
    "-C", resolve(process.cwd(), "../.."), "rev-parse", "--verify", "HEAD",
  ], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim()
  const expectedRevision = process.env.COINZILLA_SOURCE_REVISION ?? repositoryHead

  for (const invalidRevision of ["not-a-git-commit", 123]) {
    const database = createDatabase()
    const eventBus = new EventBus()
    let serverInput
    const service = await startTradingHistoryApi({
      database,
      eventBus,
      env: {
        TRADING_MODE: "testnet",
        COINZILLA_SOURCE_REVISION: invalidRevision,
      },
      logger: {
        info() {},
      },
      startServer: async (input) => {
        serverInput = input
        return {
          address: {
            address: "127.0.0.1",
            port: 4201,
          },
          close: async () => {},
        }
      },
    })
    const blocked = serverInput.scenarioRunner.submit({
      strategyId: "legacy-position-reducer",
      scenarioId: "not-registered",
      input: {},
    })
    assert.equal(blocked.sourceRevision, expectedRevision,
      "Invalid feature build metadata must fall back to trusted process metadata or the checked-out commit.")
    await service.close()
    await eventBus.close()
  }
})

test("derives the source revision from a clean Git checkout when build metadata is absent", async (t) => {
  const repositoryRoot = resolve(process.cwd(), "../..")
  const expectedRevision = execFileSync("git", [
    "-C", repositoryRoot, "rev-parse", "--verify", "HEAD",
  ], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim()
  const worktreeStatus = execFileSync("git", [
    "-C", repositoryRoot, "status", "--porcelain", "--untracked-files=all",
  ], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim()
  if (worktreeStatus) {
    t.skip("A dirty checkout must not claim that HEAD identifies the running source tree.")
    return
  }

  const database = createDatabase()
  const eventBus = new EventBus()
  let serverInput
  const service = await startTradingHistoryApi({
    database,
    eventBus,
    env: {
      TRADING_MODE: "testnet",
    },
    logger: {
      info() {},
    },
    startServer: async (input) => {
      serverInput = input
      return {
        address: {
          address: "127.0.0.1",
          port: 4201,
        },
        close: async () => {},
      }
    },
  })
  const blocked = serverInput.scenarioRunner.submit({
    strategyId: "legacy-position-reducer",
    scenarioId: "not-registered",
    input: {},
  })

  assert.equal(blocked.sourceRevision, expectedRevision,
    "A clean source checkout must stamp runs with the exact checked-out commit.")
  await service.close()
  await eventBus.close()
})

test("Scenario Runner host marks runtime simulation executable only with a factory-verified adapter", async () => {
  const eventBus = new EventBus()
  const adapter = createProcessScenarioAdapter({
    strategyId: "legacy-position-reducer",
    spawnSandboxedWorker: createNodeGuardedSimulationLauncher(),
  })
  const host = createScenarioRunnerHost({
    eventBus,
    sourceRevision: "c".repeat(40),
    strategyRegistrations: [{
      strategyId: "legacy-position-reducer",
      strategyKey: "RS",
      strategyName: "Legacy Position Reducer",
      scenarios: getLegacyPositionReducerRunnerCatalog({ scenarioDefinitions: legacyPositionReducerScenarioRegistry }),
    }],
    adapters: [adapter],
  })
  const registration = host.catalog.find((item) => item.strategyId === "legacy-position-reducer")
  const runtimeScenario = registration.scenarios.find((item) =>
    item.id === "RS-RUNTIME-SELL-SUBMISSION-001")
  assert.equal(runtimeScenario.executable, true)
  assert.equal(runtimeScenario.executionStatus, "EXECUTABLE")
  assert.equal(runtimeScenario.status, "PARTIAL",
    "Simulation execution does not promote production acceptance.")
  await host.runner.close()
  await eventBus.close()
})


async function waitForScenarioRun({ apiBase, runId }) {
  let latestRun = null
  for (let attempt = 0; attempt < SCENARIO_RUN_STATUS_POLL_ATTEMPTS; attempt += 1) {
    const response = await fetch(`${apiBase}/runs/${encodeURIComponent(runId)}`)
    assert.equal(response.status, 200,
      "The local HTTP API must expose the accepted run for authoritative status recovery.")
    const envelope = await response.json()
    latestRun = envelope.data
    if (["Completed", "Failed", "Cancelled", "Timed out", "Blocked"].includes(latestRun.status)) {
      return latestRun
    }
    await new Promise((complete) => setTimeout(complete, SCENARIO_RUN_STATUS_POLL_INTERVAL_MS))
  }
  return latestRun
}

async function executeScenarioThroughApi({
  apiBase,
  scenario,
  definition = scenario,
  strategyId = "legacy-position-reducer",
  input = scenario.defaultInput ?? {},
  execution,
}) {
  const graphExecution = execution ?? createScenarioGraphExecutionPayload({ scenario: definition })
  const response = await fetch(`${apiBase}/runs`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
    },
    body: JSON.stringify({
      strategyId,
      scenarioId: scenario.id,
      input,
      ...(graphExecution === undefined ? {} : { execution: graphExecution }),
    }),
  })
  assert.equal(response.status, 202,
    `The local HTTP API must accept scenario ${scenario.id}.`)
  const envelope = await response.json()
  return waitForScenarioRun({
    apiBase,
    runId: envelope.data.runId,
  })
}

function assertCanonicalLegacyPositionReducerInventory({ apiScenarios, canonicalScenarios }) {
  assert.deepEqual(
    apiScenarios.map((scenario) => scenario.id).sort(),
    canonicalScenarios.map((scenario) => scenario.id).sort(),
    "The public API must expose the complete canonical Legacy Position Reducer scenario inventory.",
  )
  const executableCanonicalScenarios = canonicalScenarios.filter((scenario) => scenario.executable === true)
  const blockedCanonicalScenarios = canonicalScenarios.filter((scenario) => scenario.executable !== true)
  const scenarios = apiScenarios.filter((scenario) => scenario.executable === true)
  assert.deepEqual(
    scenarios.map((scenario) => scenario.id).sort(),
    executableCanonicalScenarios.map((scenario) => scenario.id).sort(),
    "Only canonical scenarios with complete production proof may enter executable DSR/HSR acceptance.",
  )
  for (const blockedScenario of blockedCanonicalScenarios) {
    const publishedScenario = apiScenarios.find((scenario) => scenario.id === blockedScenario.id)
    assert.equal(publishedScenario.executionStatus, "BLOCKED",
      `Partial canonical scenario ${blockedScenario.id} must remain blocked in the public catalogue.`)
    assert.ok(publishedScenario.readinessReasons.length > 0,
      `Blocked canonical scenario ${blockedScenario.id} must explain its readiness gap.`)
  }
  return scenarios
}

function assertScenarioRunSucceeded({
        scenario,
        result,
      }) {
  assert.ok(result, `Scenario ${scenario.id} must reach a terminal state.`)
  assert.equal(result.status, "Completed",
    `Scenario ${scenario.id} must complete its production-flow simulation: ${JSON.stringify({
      status: result.status,
      error: result.error,
      diagnostics: result.diagnostics,
      output: result.output,
    })}`)
  assert.equal(result.output.passed, true,
    `Scenario ${scenario.id} must satisfy its expected assertions. Failure evidence: ${JSON.stringify({
      assertions: result.output.assertions.filter((assertion) => assertion.passed !== true),
      trace: result.output.trace,
    })}`)
  assert.ok(result.output.assertions.length > 0,
    `Scenario ${scenario.id} must return its assertion evidence.`)
  assert.ok(result.output.assertions.every((assertion) =>
    assertion.passed === true && typeof assertion.name === "string" && assertion.name.trim().length > 0),
  `Scenario ${scenario.id} must return named passing assertions.`)
  assert.ok(result.output.trace.length > 0,
    `Scenario ${scenario.id} must return its execution trace.`)
  assert.ok(result.output.trace.some((step) =>
    typeof step.source === "string" && step.source.trim().length > 0 &&
    step.source !== "run-local-canonical-fill-fixture"),
  `Scenario ${scenario.id} must identify a production function or workflow in its trace.`)
  assert.equal(result.replayProvenance.verified, false,
    "Local simulation must not imply trusted exact-replay provenance.")
}

async function loadWindowsScenarioInventory({ apiBase }) {
  const catalogResponse = await fetch(`${apiBase}/catalog`)
  assert.equal(catalogResponse.status, 200,
    "The local Harvester API must expose the scenario catalogue on Windows.")
  const catalogEnvelope = await catalogResponse.json()
  const canonicalScenarios = getLegacyPositionReducerRunnerCatalog({
    scenarioDefinitions: legacyPositionReducerScenarioRegistry,
  })
  const apiRegistration = catalogEnvelope.data.find((strategy) => strategy.strategyId === "legacy-position-reducer")
  assert.ok(apiRegistration,
    "The public RS catalogue must expose its canonical strategy registration.")
  const scenarios = assertCanonicalLegacyPositionReducerInventory({
    apiScenarios: apiRegistration.scenarios,
    canonicalScenarios,
  })
  return {
    scenarios,
    canonicalScenarios,
  }
}

function createWindowsScenarioExecutionCases({
      scenario,
      definition,
    }) {
  const graphSubcases = Array.isArray(definition.subcases)
    ? definition.subcases.filter((subcase) => Array.isArray(subcase.graphSteps))
    : []
  if (graphSubcases.length === 0) {
    return [{
      input: scenario.defaultInput ?? {},
      execution: undefined,
    }]
  }
  return graphSubcases.map((subcase) => ({
    input: subcase.input ?? definition.defaultInput ?? definition.input,
    execution: createScenarioGraphExecutionPayload({
      scenario: definition,
      steps: subcase.graphSteps,
    }),
  }))
}

async function executeWindowsScenarioInventory({ apiBase, scenarios, canonicalScenarios }) {
  const completedRuns = []
  for (const scenario of scenarios) {
    const definition = canonicalScenarios.find(({ id }) => id === scenario.id)
    const executionCases = createWindowsScenarioExecutionCases({
      scenario,
      definition,
    })
    for (const executionCase of executionCases) {
      const result = await executeScenarioThroughApi({
        apiBase,
        scenario,
        definition,
        input: executionCase.input,
        execution: executionCase.execution,
      })
      assertScenarioRunSucceeded({
        scenario,
        result,
      })
      completedRuns.push(result)
    }
  }
  return completedRuns
}

async function assertWindowsScenarioRunHistory({ apiBase, completedRuns }) {
  const historyResponse = await fetch(`${apiBase}/runs`)
  assert.equal(historyResponse.status, 200,
    "The Dashboard history endpoint must return completed Windows simulation runs.")
  const historyEnvelope = await historyResponse.json()
  const expectedRetainedRuns = completedRuns.slice(-MAX_STORED_SCENARIO_RUNS)
  assert.equal(historyEnvelope.data.length, expectedRetainedRuns.length,
    "Bounded Scenario Runner history must retain the newest 100 completed Windows runs.")
  assert.deepEqual(
    historyEnvelope.data.map((run) => run.runId).sort(),
    expectedRetainedRuns.map((run) => run.runId).sort(),
    "Run history must contain the exact newest retained scenario run identities.",
  )
}

test("executes every executable RS production-flow scenario through the local Harvester HTTP API on Windows", { skip: process.platform !== "win32" }, async () => {
  const eventBus = new EventBus()
  const service = await startTradingHistoryApi({
    database: createDatabase(),
    eventBus,
    env: {
      TRADING_MODE: "testnet",
      HARVESTER_API_PORT: "0",
      COINZILLA_SOURCE_REVISION: "d".repeat(40),
    },
    logger: { info() {} },
  })
  const apiBase = `http://127.0.0.1:${service.address.port}/api/v1/scenario-runner`

  try {
    const { scenarios, canonicalScenarios } = await loadWindowsScenarioInventory({ apiBase })
    const completedRuns = await executeWindowsScenarioInventory({
      apiBase,
      scenarios,
      canonicalScenarios,
    })
    await assertWindowsScenarioRunHistory({
      apiBase,
      completedRuns,
    })
  } finally {
    await service.close()
    await eventBus.close()
  }
})


const CONSERVATIVE_RECOVERY_DUST_CASE_IDS = Object.freeze({
  "CON-RECOVERY-002": ["zro-quantity-step", "positive-sub-step"],
  "CON-RECOVERY-003": ["minimum-quantity", "minimum-notional"],
  "CON-RECOVERY-004": [
    "sellable-residual",
    "zero-notional",
    "non-terminal-sell",
    "below-minimum-profit",
    "price-filter-blocked",
  ],
})

async function executeConservativeRecoveryDustCases({ apiBase, scenarios }) {
  const completedRuns = []
  for (const scenario of scenarios) {
    for (const caseId of CONSERVATIVE_RECOVERY_DUST_CASE_IDS[scenario.id]) {
      const result = await executeScenarioThroughApi({
        apiBase,
        scenario,
        strategyId: "CG-conservative",
        input: { caseId },
      })
      assertScenarioRunSucceeded({
        scenario,
        result,
      })
      assert.equal(result.output.source, "production-application-workflow",
        `Conservative scenario ${scenario.id}/${caseId} must report production application-workflow execution.`)
      assert.ok(result.output.trace.some((step) => step.source === "recordRecoveryCycleCompleted"),
        `Conservative scenario ${scenario.id}/${caseId} must expose the production recovery completion recorder in its trace.`)
      completedRuns.push(result)
    }
  }
  return completedRuns
}

async function executeAndAssertConservativeFilterScenario({ apiBase, scenario }) {
  const result = await executeScenarioThroughApi({
    apiBase,
    scenario,
    strategyId: "CG-conservative",
  })
  assertScenarioRunSucceeded({
    scenario,
    result,
  })
  assert.equal(result.output.source, "production-domain-functions",
    "The filter lifecycle run must identify its production domain-function execution source.")
  assert.equal(result.output.scenarioId, "CON-FILTER-002")
  for (const source of [
    "evaluateConservativeStrategy",
    "createMarketMetadataCache",
    "refreshFiltersAfterDefiniteBrokerRejection",
  ]) {
    assert.ok(result.output.trace.some((step) => step.source === source),
      `The Windows API run must execute the production ${source} function used by trading.`)
  }
  return result
}

test("executes Conservative recovery-dust subcases and filter lifecycle through the local Dashboard API on Windows", { skip: process.platform !== "win32" }, async () => {
  const eventBus = new EventBus()
  const service = await startTradingHistoryApi({
    database: createDatabase(),
    eventBus,
    env: {
      TRADING_MODE: "testnet",
      HARVESTER_API_PORT: "0",
      COINZILLA_SOURCE_REVISION: "e".repeat(40),
    },
    logger: { info() {} },
  })
  const apiBase = `http://127.0.0.1:${service.address.port}/api/v1/scenario-runner`

  try {
    const catalogResponse = await fetch(`${apiBase}/catalog`)
    assert.equal(catalogResponse.status, 200,
      "The local Harvester API must expose the Conservative scenario catalogue on Windows.")
    const catalogEnvelope = await catalogResponse.json()
    const registration = catalogEnvelope.data.find((strategy) => strategy.strategyId === "CG-conservative")
    assert.ok(registration,
      "The Dashboard API must publish the Conservative scenario registration.")
    const recoveryDustScenarioIds = new Set(["CON-RECOVERY-002", "CON-RECOVERY-003", "CON-RECOVERY-004"])
    const scenarios = registration.scenarios.filter((scenario) =>
      scenario.executable === true && recoveryDustScenarioIds.has(scenario.id))
    assert.equal(scenarios.length, 3,
      "The three recovery-dust application scenarios must be executable through the local Windows runner.")

    const completedRuns = await executeConservativeRecoveryDustCases({
      apiBase,
      scenarios,
    })

    assert.equal(completedRuns.length, 9,
      "The local Dashboard runner must execute all nine recovery-dust subcases, not only each catalogue parent.")

    const filterScenario = registration.scenarios.find((scenario) => scenario.id === "CON-FILTER-002")
    assert.ok(filterScenario?.executable,
      "The filter lifecycle scenario must be marked executable by the Harvester catalogue.")
    const filterRun = await executeAndAssertConservativeFilterScenario({
      apiBase,
      scenario: filterScenario,
    })
    const allCompletedRuns = [...completedRuns, filterRun]

    const historyResponse = await fetch(`${apiBase}/runs`)
    assert.equal(historyResponse.status, 200,
      "The Dashboard history endpoint must expose completed Conservative scenario runs.")
    const historyEnvelope = await historyResponse.json()
    assert.equal(historyEnvelope.data.length, allCompletedRuns.length,
      "All nine recovery-dust subcases and the filter lifecycle run must appear in local Scenario Runner history.")
    assert.deepEqual(
      historyEnvelope.data.map((run) => run.runId).sort(),
      allCompletedRuns.map((run) => run.runId).sort(),
      "Local run history must preserve the exact identities of all ten completed Conservative scenario runs.",
    )
  } finally {
    await service.close()
    await eventBus.close()
  }
})

test("starts the runtime API without relational history persistence and marks history queries unavailable", async () => {
  const eventBus = new EventBus()
  let serverInput
  const service = await startTradingHistoryApi({
    eventBus,
    env: {
      TRADING_MODE: "testnet",
    },
    logger: {
      info() {},
      warn() {},
    },
    startServer: async (input) => {
      serverInput = input
      return {
        address: {
          address: "127.0.0.1",
          port: 4201,
        },
        close: async () => {},
      }
    },
  })

  assert.equal(serverInput.queries.getSummary().ok, false,
    "Persisted-history metadata must not claim success without its relational database.")
  assert.equal(serverInput.queries.getSummary().errors[0].code,
    "HARVESTER_TRADING_HISTORY_PERSISTENCE_UNAVAILABLE",
    "Missing history persistence must have an explicit stable error code.")
  for (const method of ["listOrders", "getOrder", "listFills", "getFill", "listCommissions"]) {
    const result = serverInput.queries[method]()
    assert.equal(result.ok, false, `${method} must remain unavailable without relational persistence.`)
    assert.equal(result.errors[0].code, "HARVESTER_TRADING_HISTORY_PERSISTENCE_UNAVAILABLE",
      `${method} must report the same explicit history-persistence failure.`)
  }

  await service.close()
  await eventBus.close()
})


function createEmptyLedgerPersistence() {
  return {
    available: true,
    positionRepository: {
      async applyFillPage() {},
      async beginRebuild() {},
      async completeRebuild() {},
      async listPositions() {
        return []
      },
    },
    executionRepository: {
      async saveSyncStatus({ status }) {
        return status
      },
      async getSyncStatus() {
        return null
      },
      async listExecutions() {
        return []
      },
    },
    orderRepository: {
      async upsertHistorical() {},
      async findByExchangeOrderIdentity() {
        return null
      },
      async getOldestPendingOrderId() {
        return null
      },
      async listPendingOrders() {
        return []
      },
      async applyFillPage() {
        return { ordersUpdated: 0,
fillsReconciled: 0 }
      },
      async canRemoveReconciledTerminalOrder() {
        return true
      },
      async removeReconciledTerminalOrder() {
        return true
      },
    },
    cursorRepository: {
      async get() {
        return {
          lastOrderId: null,
          lastTradeId: null,
          lastExecutedAt: null,
          reconciliationVersion: null,
        }
      },
      async saveOrderCursor() {},
      async saveTradeCursor() {},
      async beginHistoryReconciliation() {},
      async markHistoryReconciled() {},
    },
  }
}

test("logs and returns an explicit empty Ledger state when no active broker account scopes exist", async () => {
  const eventBus = new EventBus()
  const logs = []
  let serverInput
  const service = await startTradingHistoryApi({
    database: createDatabase(),
    eventBus,
    ledgerPersistence: createEmptyLedgerPersistence(),
    runtime: {
      accountRuntimes: [],
    },
    env: {
      TRADING_MODE: "testnet",
    },
    logger: {
      info() {},
      warn: (entry) => logs.push(entry),
    },
    startServer: async (input) => {
      serverInput = input
      return {
        address: {
          address: "127.0.0.1",
          port: 4201,
        },
        close: async () => {},
      }
    },
  })

  const snapshot = await serverInput.ledger.getSnapshot()
  assert.deepEqual(snapshot.executions, [],
    "An empty active-account scope must not fabricate execution history.")
  assert.deepEqual(snapshot.marketSummaries, [],
    "An empty active-account scope must return an explicit empty read model.")
  assert.ok(logs.some((entry) => entry.errorCode === "LEDGER_NO_ACTIVE_ACCOUNTS"),
    "Harvester must log why the Ledger cannot synchronize when no account runtimes are active.")
  await service.close()
  await eventBus.close()
})


function compareMemoryRecords(...values) {
  const [left, right, sort] = values
  let comparison = 0
  if (left[sort.field] < right[sort.field]) {
    comparison = -1
  } else if (left[sort.field] > right[sort.field]) {
    comparison = 1
  }
  return sort.direction === "desc" ? -comparison : comparison
}

function createMemoryLedgerDatabase() {
  const collections = new Map()
  function recordsFor(collection) {
    if (!collections.has(collection)) {
      collections.set(collection, new Map())
    }
    return collections.get(collection)
  }
  return {
    collections,
    async create({ collection, record }) {
      const records = recordsFor(collection)
      if (records.has(record.id)) {
        const error = new Error("Duplicate record")
        error.code = "DB_RECORD_CONFLICT"
        throw error
      }
      records.set(record.id, structuredClone(record))
      return structuredClone(record)
    },
    async readOne({ collection, id }) {
      const record = recordsFor(collection).get(id)
      return record ? structuredClone(record) : null
    },
    async readMany({ collection, query }) {
      const filter = query?.filter ?? {}
      const rows = [...recordsFor(collection).values()]
        .filter((record) => Object.entries(filter).every(([key, value]) => record[key] === value))
      for (const sort of [...(query?.sort ?? [])].reverse()) {
        rows.sort((...values) => compareMemoryRecords(...values, sort))
      }
      const offset = query?.offset ?? 0
      const limit = query?.limit ?? rows.length
      return structuredClone(rows.slice(offset, offset + limit))
    },
    async update({ collection, id, changes }) {
      const records = recordsFor(collection)
      const record = {
        ...records.get(id),
        ...changes,
      }
      records.set(id, record)
      return structuredClone(record)
    },
    async delete({ collection, id }) {
      return recordsFor(collection).delete(id)
    },
  }
}

function createLiveLedgerRuntime({ market, broker }) {
  return {
    accountRuntimes: [{
      tradingMode: "testnet",
      providerType: "binance",
      providerInstanceId: "binance-testnet-primary",
      accountId: "binance-primary",
      executionSymbols: ["DOGEUSDT"],
      getMarketMetadata: () => ({ market }),
      getBrokerHistoryReader: () => broker,
    }],
  }
}

function createLiveFillEvent({ tradeId = "trade-17" } = {}) {
  return {
    name: "execution.fill_applied",
    source: "test-harvester",
    data: {
      fillId: `binance:DOGEUSDT:${tradeId}`,
      tradeId,
      brokerOrderId: "9",
      clientOrderId: "client-9",
      providerType: "binance",
      providerInstanceId: "binance-testnet-primary",
      accountId: "binance-primary",
      symbol: "DOGEUSDT",
      side: "BUY",
      price: "0.125",
      quantity: "10",
      quoteQuantity: "1.25",
      liquidityRole: "TAKER",
      executedAt: 1_795_000_000_000,
      commissions: [{
        amount: "0.01",
        assetId: "asset:BNB",
        asset: "BNB",
        quoteValue: {
          amount: "0.001",
          assetId: "asset:USDT",
          asset: "USDT",
        },
      }],
      commissionStatus: "COMPLETE",
    },
  }
}

function createLiveHistoryBroker({ market }) {
  const feeAsset = new Asset({ id: "asset:BNB",
code: "BNB" })
  const fills = ["17", "18"].map((tradeId) => new Fill({
    tradeId,
    brokerOrderId: "9",
    clientOrderId: "client-9",
    market,
    side: "BUY",
    price: new Money({ amount: "0.125",
asset: market.quoteAsset }),
    quantity: new Quantity({ amount: "10",
asset: market.baseAsset }),
    quoteQuantity: new Money({ amount: "1.25",
asset: market.quoteAsset }),
    liquidityRole: "TAKER",
    executedAt: 1_795_000_000_000,
    commissions: [new Commission({
      amount: new Money({ amount: "0.01",
asset: feeAsset }),
      quoteValue: new Money({ amount: "0.001",
asset: market.quoteAsset }),
    })],
    commissionStatus: "COMPLETE",
  }))
  return {
    async getExchangeMarkets() {
      return {
        ok: true,
        data: [market],
      }
    },
    async getCanonicalOrderHistory() {
      return { ok: true,
data: [] }
    },
    async getOpenOrders() {
      return { ok: true,
data: [] }
    },
    async getCanonicalOrder() {
      return { ok: true,
data: null }
    },
    async getFills({ fromId, limit }) {
      return {
        ok: true,
        data: fills.filter((fill) =>
          fromId === undefined || BigInt(fill.tradeId) >= BigInt(fromId))
          .slice(0, limit),
      }
    },
  }
}

async function startLiveFillLedgerApi({ eventBus, database, onServerInput, broker }) {
  const canonicalMarket = new Market({
    venue: "binance",
    symbol: "DOGEUSDT",
    baseAsset: new Asset({
      id: "asset:DOGE",
      code: "DOGE",
    }),
    quoteAsset: new Asset({
      id: "asset:USDT",
      code: "USDT",
    }),
  })
  const persistence = createEmptyLedgerPersistence()
  const historyRepositories = createLedgerHistoryRepositories({ database })
  persistence.positionRepository = createLedgerPositionRepository({ database })
  persistence.orderRepository = historyRepositories.orderRepository
  persistence.cursorRepository = historyRepositories.cursorRepository
  persistence.executionRepository = createLedgerExecutionRepository({ database })
  return startTradingHistoryApi({
    database: createDatabase(),
    eventBus,
    ledgerPersistence: persistence,
    runtime: createLiveLedgerRuntime({
      market: canonicalMarket,
      broker,
    }),
    env: {
      TRADING_MODE: "testnet",
    },
    logger: {
      info() {},
      warn() {},
      error() {},
    },
    startServer: async (input) => {
      onServerInput(input)
      return {
        address: {
          address: "127.0.0.1",
          port: 4201,
        },
        close: async () => {},
      }
    },
  })
}

async function waitForLedgerSynchronization({ ledger } = {}) {
  let synchronizationStatuses = await ledger.getSynchronizationStatuses()
  for (let attempt = 0; attempt < 500 && !synchronizationStatuses.some(({ status }) =>
    status?.status === "completed" || status?.status === "failed"); attempt += 1) {
    await delay(10)
    synchronizationStatuses = await ledger.getSynchronizationStatuses()
  }
  return {
    status: synchronizationStatuses[0]?.status,
    synchronizationStatuses,
  }
}

function assertCompactLedgerSnapshot({ snapshot, database } = {}) {
  assert.equal(snapshot.executions.length, 0,
    "Live fill events must never create permanent per-fill Ledger records.")
  assert.equal(snapshot.marketSummaries.length, 1)
  assert.equal(snapshot.marketSummaries[0].totalBoughtQuantity, "20")
  assert.equal(snapshot.marketSummaries[0].remainingQuantity, "20")
  assert.equal(snapshot.marketSummaries[0].remainingCostBasis, "2.502")
  assert.equal(snapshot.positions.length, 1)
  assert.equal(snapshot.positions[0].remainingQuantity, "20")
  assert.equal(snapshot.positions[0].remainingCostBasis, "2.502")
  assert.equal(database.collections.get("ledger_executions")?.size ?? 0, 0,
    "The legacy per-fill collection must remain untouched by compact synchronization.")
}

test("live fill events trigger canonical broker-history sync without permanent per-fill Ledger records", async () => {
  const eventBus = new EventBus()
  const database = createMemoryLedgerDatabase()
  const canonicalMarket = new Market({
    venue: "binance",
    symbol: "DOGEUSDT",
    baseAsset: new Asset({ id: "asset:DOGE",
code: "DOGE" }),
    quoteAsset: new Asset({ id: "asset:USDT",
code: "USDT" }),
  })
  const broker = createLiveHistoryBroker({ market: canonicalMarket })
  let serverInput
  const service = await startLiveFillLedgerApi({
    eventBus,
    database,
    broker,
    onServerInput: (input) => {
      serverInput = input
    },
  })

  try {
    const first = eventBus.publish(createLiveFillEvent())
    const replay = eventBus.publish(createLiveFillEvent())
    const second = eventBus.publish(createLiveFillEvent({ tradeId: "18" }))
    assert.equal(first.ok, true)
    assert.equal(replay.ok, true)
    assert.equal(second.ok, true)
    await eventBus.flush()
    const { status, synchronizationStatuses } = await waitForLedgerSynchronization({
      ledger: serverInput.ledger,
    })
    assert.equal(
      status?.status,
      "completed",
      `Live-fill history synchronization must complete successfully: ${JSON.stringify(synchronizationStatuses)}`,
    )
    const snapshot = await serverInput.ledger.getSnapshot()
    assertCompactLedgerSnapshot({
      snapshot,
      database,
    })
  } finally {
    await service.close()
    await eventBus.close()
  }
})







function createStartupHistoryOrder() {
  const baseAsset = new Asset({
    id: "doge",
    code: "DOGE",
  })
  const quoteAsset = new Asset({
    id: "usdt",
    code: "USDT",
  })
  const market = new Market({
    venue: "binance",
    symbol: "DOGEUSDT",
    baseAsset,
    quoteAsset,
  })
  return new CanonicalOrder({
    providerInstanceId: "binance-testnet-primary",
    providerType: "binance",
    accountId: "binance-primary",
    clientOrderId: "startup-history-order",
    brokerOrderId: "1",
    market,
    side: "BUY",
    type: "LIMIT",
    limitPrice: new Money({
      amount: "0.1",
      asset: quoteAsset,
    }),
    originalQuantity: new Quantity({
      amount: "1",
      asset: baseAsset,
    }),
    executedQuantity: new Quantity({
      amount: "0",
      asset: baseAsset,
    }),
    status: "OPEN",
    createdAt: 1,
    updatedAt: 1,
    completedAt: 200,
  })
}

function createStartupSyncBroker() {
  let releaseHistoryPage
  let resolveRunning
  let fillRequests = 0
  const historyPageGate = new Promise((resolveGate) => {
    releaseHistoryPage = resolveGate
  })
  const running = new Promise((resolveGate) => {
    resolveRunning = resolveGate
  })
  const broker = {
    async getExchangeMarkets() {
      return {
        ok: true,
        data: [createStartupHistoryOrder().market],
      }
    },
    async getOpenOrders() {
      return { ok: true,
data: [] }
    },
    async getCanonicalOrder() {
      return { ok: true,
data: null }
    },
    async getCanonicalOrderHistory() {
      return {
        ok: true,
        data: [createStartupHistoryOrder()],
      }
    },
    async getFills() {
      fillRequests += 1
      resolveRunning()
      await historyPageGate
      return {
        ok: true,
        data: [],
      }
    },
  }
  return {
    broker,
    running,
    releaseHistoryPage,
    fillRequests: () => fillRequests,
  }
}

function createStartupSyncPersistence({ onCompleted } = {}) {
  const persistence = createEmptyLedgerPersistence()
  const statuses = new Map()
  persistence.executionRepository.saveSyncStatus = async ({ scope, status }) => {
    statuses.set(JSON.stringify(scope), status)
    if (status.status === "completed") {
      onCompleted(status)
    }
    return status
  }
  persistence.executionRepository.getSyncStatus = async ({ environment, providerIdentity }) =>
    statuses.get(JSON.stringify({
      environment,
      providerIdentity,
    })) ?? null
  persistence.getTestStatuses = () => [...statuses.values()]
  return persistence
}

async function createStartupLedgerSyncFixture() {
  const eventBus = new EventBus()
  const { broker, running, releaseHistoryPage, fillRequests } = createStartupSyncBroker()
  let resolveCompleted
  const completed = new Promise((resolveGate) => {
    resolveCompleted = resolveGate
  })
  const persistence = createStartupSyncPersistence({
    onCompleted: resolveCompleted,
  })
  const logs = []
  let serverInput
  const service = await startTradingHistoryApi({
    database: createDatabase(),
    eventBus,
    ledgerPersistence: persistence,
    runtime: {
      accountRuntimes: [{
        tradingMode: "testnet",
        providerType: "binance",
        providerInstanceId: "binance-testnet-primary",
        accountId: "binance-primary",
        executionSymbols: ["DOGEUSDT"],
        getMarketMetadata: () => ({ market: createStartupHistoryOrder().market }),
        getBrokerHistoryReader: () => broker,
      }],
    },
    env: {
      TRADING_MODE: "testnet",
    },
    logger: {
      info() {},
      warn() {},
      error: (entry) => logs.push(entry),
    },
    startServer: async (input) => {
      serverInput = input
      return {
        address: {
          address: "127.0.0.1",
          port: 4201,
        },
        close: async () => {},
      }
    },
  })
  return {
    eventBus,
    service,
    serverInput,
    running,
    completed,
    fillRequests,
    releaseHistoryPage,
    persistence,
    logs,
  }
}

test("automatically synchronizes MongoDB Ledger history during API startup and shares the account guard with manual sync", async () => {
  const fixture = await createStartupLedgerSyncFixture()
  try {
    await Promise.race([
      fixture.running,
      delay(2_000).then(async () => {
        const statuses = await fixture.serverInput.ledger.getSynchronizationStatuses()
        throw new Error(`Startup did not begin the configured account's Ledger history synchronization: ${JSON.stringify({
          statuses,
          persistedStatuses: fixture.persistence.getTestStatuses(),
          logs: fixture.logs,
        })}`)
      }),
    ])
    assert.equal(fixture.fillRequests(), 1, "Harvester startup must automatically start one broker trade-history scan for the configured account.")
    const manualResults = await fixture.serverInput.ledger.startSynchronization()
    assert.equal(manualResults[0].status, "already_running", "The Dashboard manual trigger must reuse the active startup synchronization guard.")
    fixture.releaseHistoryPage()
    const finalStatus = await fixture.completed
    assert.equal(finalStatus.status, "completed", "The startup synchronization must persist its successful final status.")
    assert.equal(finalStatus.marketsQueried[0], "DOGEUSDT", "The startup synchronization must report the market whose broker history was scanned.")
  } finally {
    fixture.releaseHistoryPage()
    await fixture.service.close()
    await fixture.eventBus.close()
  }
})


test("keeps Harvester API startup available when optional YouTube initialization fails", async () => {
  const { eventBus, service, serverInput } = await startApiForScenarioPlatform({
    platform: "linux",
    nodeEnvironment: "production",
  })
  try {
    assert.equal(
      serverInput.additionalRequestHandler,
      undefined,
      "An unavailable optional YouTube database must not be mounted as a partially initialized handler.",
    )
    assert.equal(service.address.port, 4201, "The existing Harvester API listener must still start.")
  } finally {
    await service.close()
    await eventBus.close()
  }
})

test("keeps Harvester API startup available when its independent YouTube SQLite database cannot initialize", async () => {
  const eventBus = new EventBus()
  let serverInput
  const service = await startTradingHistoryApi({
    database: createDatabase(),
    eventBus,
    env: {
      TRADING_MODE: "testnet",
      NODE_ENV: "test",
      YOUTUBE_MANAGER_CREDENTIAL_KEYS: JSON.stringify({
        v1: Buffer.alloc(32, 9).toString("base64url"),
      }),
      YOUTUBE_MANAGER_ACTIVE_CREDENTIAL_KEY_VERSION: "v1",
      YOUTUBE_MANAGER_DATABASE_PATH: "relative-youtube-manager.db",
    },
    logger: {
      info() {},
      warn() {},
    },
    startServer: async (input) => {
      serverInput = input
      return {
        address: {
          address: "127.0.0.1",
          port: 4201,
        },
        close: async () => {},
      }
    },
  })
  try {
    assert.equal(
      serverInput.additionalRequestHandler,
      undefined,
      "An invalid independent YouTube database path must fail closed without mounting a partial feature.",
    )
    assert.equal(service.address.port, 4201,
      "An optional YouTube database initialization failure must not prevent the shared Harvester API from starting.")
  } finally {
    await service.close()
    await eventBus.close()
  }
})



test("uses the explicit API environment ahead of the process trading-mode setting", async () => {
  const eventBus = new EventBus()
  let serverInput
  const service = await startTradingHistoryApi({
    database: createDatabase(),
    eventBus,
    environment: "live",
    env: {
      TRADING_MODE: "testnet",
    },
    platform: "darwin",
    logger: { info() {} },
    startServer: async (input) => {
      serverInput = input
      return {
        address: {
          address: "127.0.0.1",
          port: 4201,
        },
        close: async () => {},
      }
    },
  })

  try {
    assert.equal(serverInput.environment, "live",
      "An explicitly selected API environment must take precedence over TRADING_MODE.")
  } finally {
    await service.close()
    await eventBus.close()
  }
})
