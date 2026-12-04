import test from "node:test"
import assert from "node:assert/strict"
import { createScenarioRunnerHost } from "../../../src/infrastructure/http/create-scenario-runner-host.js"
import { handleScenarioRunnerRequest } from "../../../src/infrastructure/http/scenario-runner-api.js"
import {
  createNodeGuardedSimulationLauncher,
} from "../../../src/infrastructure/scenario-runner/create-node-guarded-simulation-launcher.js"
import {
  createProcessScenarioAdapter,
} from "../../../src/infrastructure/scenario-runner/create-process-scenario-adapter.js"
import { SCENARIO_WORKER_ADAPTERS } from "./worker-adapters.js"
import { getScenarioRunnerStrategyRegistrations } from "./scenario-runner-strategy-registrations.js"

function createCanonicalRegistrations() {
  return getScenarioRunnerStrategyRegistrations()
}

function createHsrHost() {
  const spawnSandboxedWorker = createNodeGuardedSimulationLauncher()
  const adapters = SCENARIO_WORKER_ADAPTERS.map(({ strategyId }) =>
    createProcessScenarioAdapter({
      strategyId,
      spawnSandboxedWorker,
    }))
  return createScenarioRunnerHost({
    adapters,
    strategyRegistrations: createCanonicalRegistrations(),
  })
}

function getGeneratedIdentifierKind({ field }) {
  if (field === "clientOrderId" || field.endsWith("ClientId")) {
    return "clientOrderId"
  }
  if (field === "brokerOrderId" || field.endsWith("BrokerOrderId")) {
    return "brokerOrderId"
  }
  if (field === "cycleId" || field.endsWith("CycleId")) {
    return "cycleId"
  }
  if (field === "accountId" || field.endsWith("AccountId")) {
    return "accountId"
  }
  return null
}

function collectGeneratedIdentifiers({ value, mappings, replacements, counters }) {
  if (Array.isArray(value)) {
    for (const item of value) {
      collectGeneratedIdentifiers({
        value: item,
        mappings,
        replacements,
        counters,
      })
    }
    return
  }
  if (!value || typeof value !== "object") {
    return
  }
  for (const [field, nestedValue] of Object.entries(value)) {
    const kind = getGeneratedIdentifierKind({ field })
    if (kind && typeof nestedValue === "string") {
      let kindMappings = mappings.get(kind)
      if (!kindMappings) {
        kindMappings = new Map()
        mappings.set(kind, kindMappings)
      }
      if (!kindMappings.has(nestedValue)) {
        const sequence = (counters.get(kind) ?? 0) + 1
        counters.set(kind, sequence)
        const token = `${kind}#${sequence}`
        kindMappings.set(nestedValue, token)
        replacements.push({
          value: nestedValue,
          token,
        })
      }
    }
    collectGeneratedIdentifiers({
      value: nestedValue,
      mappings,
      replacements,
      counters,
    })
  }
}

function normalizeGeneratedIdentifiers({ value, mappings, replacements }) {
  if (Array.isArray(value)) {
    return value.map((item) => normalizeGeneratedIdentifiers({
      value: item,
      mappings,
      replacements,
    }))
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([field, nestedValue]) => {
      const kind = getGeneratedIdentifierKind({ field })
      const kindMappings = kind ? mappings.get(kind) : undefined
      if (kindMappings && typeof nestedValue === "string") {
        return [field, kindMappings.get(nestedValue)]
      }
      return [field, normalizeGeneratedIdentifiers({
        value: nestedValue,
        mappings,
        replacements,
      })]
    }))
  }
  if (typeof value === "string") {
    let normalized = value
    for (const replacement of replacements) {
      normalized = normalized.replaceAll(replacement.value, replacement.token)
    }
    return normalized
  }
  return value
}

function canonicalizeExecutorOutput({ output }) {
  const canonicalOutput = Object.fromEntries(Object.entries(output).filter(([key]) => key !== "runId"))
  const mappings = new Map()
  const replacements = []
  const counters = new Map()
  collectGeneratedIdentifiers({
    value: canonicalOutput,
    mappings,
    replacements,
    counters,
  })
  return normalizeGeneratedIdentifiers({
    value: canonicalOutput,
    mappings,
    replacements,
  })
}

function assertCanonicalExecutorEvidence({ result, hostName, registration, scenario }) {
  assert.equal(result.status, "Completed",
    `${hostName} must complete canonical scenario ${registration.strategyId}/${scenario.id}: ${JSON.stringify(result)}`)
  assert.equal(result.output?.passed, true,
    `${hostName} must pass the independent production-flow assertions for ${registration.strategyId}/${scenario.id}.`)
  assert.ok(typeof result.output?.source === "string" && result.output.source.length > 0,
    `${hostName} must identify the production composition that generated this evidence.`)
  assert.ok(result.output.output !== null && typeof result.output.output === "object" &&
    !Array.isArray(result.output.output),
  `${hostName} must retain the actual business result object for ${registration.strategyId}/${scenario.id}.`)
  assert.ok(Array.isArray(result.output.assertions) && result.output.assertions.length > 0 &&
    result.output.assertions.every((assertion) => assertion.passed === true),
  `${hostName} must retain passing independent-oracle assertions for ${registration.strategyId}/${scenario.id}.`)
  assert.ok(Array.isArray(result.output.trace) && result.output.trace.length > 0,
    `${hostName} must retain the ordered production execution trace for ${registration.strategyId}/${scenario.id}.`)
}

function getExecutableScenarios({ catalog }) {
  return catalog.flatMap((registration) =>
    registration.scenarios
      .filter((scenario) => scenario.executable === true &&
        scenario.executionStatus === "EXECUTABLE")
      .map((scenario) => ({
        registration,
        scenario,
      })))
}

function assertBlockedScenariosHaveReasons({ catalog }) {
  for (const registration of catalog) {
    for (const scenario of registration.scenarios) {
      if (scenario.executionStatus !== "BLOCKED") {
        continue
      }
      assert.ok(scenario.readinessReasons?.length > 0,
        `Blocked scenario ${registration.strategyId}/${scenario.id} requires a readiness reason.`)
    }
  }
}

async function executeHsrScenario({ host, registration, scenario }) {
  const accepted = host.runner.submit({
    strategyId: registration.strategyId,
    scenarioId: scenario.id,
    input: scenario.defaultInput ?? {},
  })
  assert.ok(["Accepted", "Starting", "Running", "Completed"].includes(accepted.status),
    `HSR must accept canonical scenario ${registration.strategyId}/${scenario.id}: ${JSON.stringify(accepted)}`)
  const result = await host.runner.waitForRun(accepted.runId)
  assertCanonicalExecutorEvidence({
    result,
    hostName: "HSR",
    registration,
    scenario,
  })
  return result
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

async function executeDsrScenario({ host, registration, scenario }) {
  const url = "/api/v1/scenario-runner/runs"
  const response = createApiResponse()
  await handleScenarioRunnerRequest({
    request: createApiRequest({
      method: "POST",
      url,
      body: JSON.stringify({
        strategyId: registration.strategyId,
        scenarioId: scenario.id,
        input: scenario.defaultInput ?? {},
      }),
    }),
    response,
    pathname: url,
    runner: host.runner,
    catalog: host.catalog,
  })
  assert.equal(response.status, 202,
    `DSR must accept the same canonical scenario ${registration.strategyId}/${scenario.id}: ${response.body}`)
  const accepted = JSON.parse(response.body).data
  const result = await host.runner.waitForRun(accepted.runId)
  assertCanonicalExecutorEvidence({
    result,
    hostName: "DSR",
    registration,
    scenario,
  })
  return result
}

test("DSR and HSR execute the complete shared executable inventory with equal production results", async () => {
  const dsrHost = createHsrHost()
  const hsrHost = createHsrHost()

  try {
    assert.deepEqual(hsrHost.catalog, dsrHost.catalog,
      "DSR and HSR must expose identical projections of the canonical scenario registrations.")
    const executableScenarios = getExecutableScenarios({
      catalog: dsrHost.catalog,
    })
    assert.ok(executableScenarios.length > 0,
      "HSR must discover the executable inventory from the actual DSR catalogue.")
    assertBlockedScenariosHaveReasons({
      catalog: dsrHost.catalog,
    })

    for (const entry of executableScenarios) {
      const [dsrResult, hsrResult] = await Promise.all([
        executeDsrScenario({
          host: dsrHost,
          registration: entry.registration,
          scenario: entry.scenario,
        }),
        executeHsrScenario({
          host: hsrHost,
          registration: entry.registration,
          scenario: entry.scenario,
        }),
      ])
      assert.deepEqual(
        canonicalizeExecutorOutput({ output: hsrResult.output }),
        canonicalizeExecutorOutput({ output: dsrResult.output }),
        `DSR/HSR result mismatch for ${entry.registration.strategyId}/${entry.scenario.id}.`)
    }

    for (const host of [dsrHost, hsrHost]) {
      const history = host.runner.listRuns()
      assert.equal(history.length, executableScenarios.length,
        "Each host must retain exactly one result for every canonical scenario it executed.")
      assert.ok(history.every((run) => run.status === "Completed" && run.output?.passed === true),
        "Neither host may silently skip, block, or report a failed canonical scenario as completed.")
    }
  } finally {
    await Promise.all([
      dsrHost.runner.close(),
      hsrHost.runner.close(),
    ])
  }
})

test("concurrent HSR runs with identical canonical inputs remain isolated and deterministic", async () => {
  const host = createHsrHost()
  const [entry] = getExecutableScenarios({
    catalog: host.catalog,
  })

  try {
    const [first, second] = await Promise.all([
      executeHsrScenario({
        host,
        registration: entry.registration,
        scenario: entry.scenario,
      }),
      executeHsrScenario({
        host,
        registration: entry.registration,
        scenario: entry.scenario,
      }),
    ])
    assert.notEqual(first.runId, second.runId,
      "Each concurrent HSR execution must own a unique run identity.")
    assert.deepEqual(
      canonicalizeExecutorOutput({ output: second.output }),
      canonicalizeExecutorOutput({ output: first.output }),
      `Concurrent HSR output mismatch for ${entry.registration.strategyId}/${entry.scenario.id}.`)
    const history = host.runner.listRuns()
    assert.equal(history.length, 2,
      "Both concurrent HSR runs must be retained independently.")
    assert.ok(history.every((run) => run.status === "Completed"),
      "Each concurrent HSR worker must terminate successfully before the host closes.")
  } finally {
    await host.runner.close()
  }
})
