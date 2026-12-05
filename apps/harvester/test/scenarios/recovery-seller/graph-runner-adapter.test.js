import assert from "node:assert/strict"
import test from "node:test"
import { Readable } from "node:stream"
import { defineScenario } from "../shared/define-scenario.js"
import {
  executeRecoverySellerRunnerScenario,
  getRecoverySellerRunnerCatalog,
} from "./runner-adapter.js"
import { createRecoverySellerHarvesterOptions } from "./executors/production-harvester-runtime.js"
import { createProcessScenarioAdapter } from "../../../src/infrastructure/scenario-runner/create-process-scenario-adapter.js"
import { createNodeGuardedSimulationLauncher } from "../../../src/infrastructure/scenario-runner/create-node-guarded-simulation-launcher.js"
import { createScenarioRunnerHost } from "../../../src/infrastructure/http/create-scenario-runner-host.js"
import { handleScenarioRunnerRequest } from "../../../src/infrastructure/http/scenario-runner-api.js"
import {
  RUNTIME_FIXTURE,
  RUNTIME_SELL_SUBMISSION_INPUT,
} from "./scenarios/runtime-factory.js"

const GRAPH = {
  startNodeId: "start",
  maxTransitions: 1,
  nodes: [
    {
      id: "start",
      kind: "STATE",
    },
    {
      id: "buy-submitted",
      kind: "TERMINAL",
    },
  ],
  transitions: [
    {
      id: "market-tick",
      from: "start",
      to: "buy-submitted",
      eventType: "MARKET_TICK",
    },
  ],
}

const DEFINITION = defineScenario({
  id: "RS-GRAPH-001",
  family: "RS-RUNTIME",
  name: "A graph market event submits a BUY through the production Harvester runtime",
  priority: "P0",
  authority: ["apps/harvester/docs/domain/recovery-seller-domain-specification.md"],
  layer: "APPLICATION",
  configFields: [],
  covers: {
    rules: [],
    decisions: [],
    states: [],
    transitions: [],
    invariants: [],
  },
  given: {
    fixture: RUNTIME_FIXTURE.name,
    input: RUNTIME_SELL_SUBMISSION_INPUT,
  },
  when: [{
    type: "execute-production-graph-event",
  }],
  then: {
    status: "COMPLETED",
    buyOrderSubmitted: true,
  },
  mustNot: [
    "replace production Harvester decisions with a synthetic expected result",
    "submit a LIVE or TESTNET exchange order",
  ],
  subcases: [],
  implementation: [
    "apps/harvester/test/scenarios/recovery-seller/executors/production-harvester-runtime.js",
  ],
  test: {
    file: "apps/harvester/test/scenarios/recovery-seller/graph-runner-adapter.test.js",
    title: "RS graph execution injects a market event through the production Harvester runtime",
  },
  status: "SPECIFIED",
  evidence: null,
  executionStatus: "EXECUTABLE",
  executable: true,
  readinessReasons: [],
  inputSchema: RUNTIME_FIXTURE.inputSchema,
  input: RUNTIME_SELL_SUBMISSION_INPUT,
  execution: {
    executorId: "recovery-seller.production-harvester-runtime",
  },
  graph: GRAPH,
})

const [CATALOG_ENTRY] = getRecoverySellerRunnerCatalog({
  scenarioDefinitions: [DEFINITION],
})

test("RS graph runner executes a market event through the production Harvester runtime", async () => {
  const result = await executeRecoverySellerRunnerScenario({
    runId: "rs-graph-market-tick",
    scenarioId: DEFINITION.id,
    definition: DEFINITION,
    catalogEntry: CATALOG_ENTRY,
    input: RUNTIME_SELL_SUBMISSION_INPUT,
    execution: {
      mode: "graph",
      replaySequence: [],
      nextStep: {
        transitionId: "market-tick",
        event: {
          type: "MARKET_TICK",
          price: "2",
        },
      },
    },
  })

  assert.equal(result.status, "COMPLETED",
    "Graph-mode requests must execute through the shared graph controller, not the legacy ordered scenario runner.")
  assert.equal(result.currentNodeId, "buy-submitted",
    "The production market event must advance the canonical graph to its BUY-submitted checkpoint.")
  assert.equal(result.history.length, 1,
    "The graph runner must record one completed production event and its evidence.")
  assert.equal(result.history[0].evidence.orders.some(({ side }) => side === "BUY"), true,
    "Graph evidence must capture the actual BUY submitted by the production Harvester runtime.")
})


test("Recovery Seller runner rejects unknown execution modes instead of falling back to ordered execution", async () => {
  await assert.rejects(executeRecoverySellerRunnerScenario({
    runId: "rs-graph-unknown-mode",
    scenarioId: DEFINITION.id,
    definition: DEFINITION,
    catalogEntry: CATALOG_ENTRY,
    input: RUNTIME_SELL_SUBMISSION_INPUT,
    execution: {
      mode: "unknown",
    },
  }), /Unsupported Recovery Seller execution mode/,
  "Unknown execution modes must fail closed instead of being interpreted as legacy scenario input.")
})

test("process-backed HSR transports graph execution separately and injects it into production runtime", async () => {
  const adapter = createProcessScenarioAdapter({
    strategyId: "RS",
    spawnSandboxedWorker: createNodeGuardedSimulationLauncher(),
  })
  const result = await adapter.execute({
    runId: "rs-graph-process-worker",
    scenarioId: DEFINITION.id,
    definition: DEFINITION,
    catalogEntry: CATALOG_ENTRY,
    input: RUNTIME_SELL_SUBMISSION_INPUT,
    execution: {
      mode: "graph",
      replaySequence: [],
      nextStep: {
        transitionId: "market-tick",
        event: {
          type: "MARKET_TICK",
          price: "2",
        },
      },
    },
  })

  assert.equal(result.status, "COMPLETED",
    "The process worker must dispatch graph mode through the shared production graph executor.")
  assert.equal(result.currentNodeId, "buy-submitted",
    "The selected graph transition must execute inside the worker and advance the graph.")
  assert.equal(result.history[0].event.type, "MARKET_TICK",
    "The event sent separately from scenario input must arrive unchanged through worker IPC.")
  assert.equal(result.history[0].event.price, "2",
    "Worker IPC must preserve the selected production event payload.")
  assert.equal(result.history[0].evidence.orders.some(({ side }) => side === "BUY"), true,
    "The worker must return evidence from the actual production simulation broker.")
})

test("Scenario Runner API dispatches graph execution through worker IPC into the production runtime", async () => {
  const host = createScenarioRunnerHost({
    sourceRevision: "a".repeat(40),
    adapters: [createProcessScenarioAdapter({
      strategyId: "RS",
      spawnSandboxedWorker: createNodeGuardedSimulationLauncher(),
    })],
    strategyRegistrations: [{
      strategyId: "RS",
      strategyName: "Recovery Seller",
      scenarios: [DEFINITION],
    }],
  })
  const execution = {
    mode: "graph",
    replaySequence: [],
    nextStep: {
      transitionId: "market-tick",
      event: {
        type: "MARKET_TICK",
        price: "2",
      },
    },
  }
  const requestBody = {
    strategyId: "RS",
    scenarioId: DEFINITION.id,
    input: RUNTIME_SELL_SUBMISSION_INPUT,
    execution,
  }
  const request = Object.assign(
    Readable.from([JSON.stringify(requestBody)]),
    {
      method: "POST",
      url: "/api/v1/scenario-runner/runs",
      headers: {},
    },
  )
  const response = {
    status: null,
    body: null,
    writeHead(status) {
      this.status = status
    },
    end(body) {
      this.body = body
    },
  }

  await handleScenarioRunnerRequest({
    request,
    response,
    pathname: "/api/v1/scenario-runner/runs",
    runner: host.runner,
    catalog: host.catalog,
  })

  assert.equal(response.status, 202,
    "The public run API must accept a valid canonical graph execution request.")
  const accepted = JSON.parse(response.body).data
  const completed = await host.runner.waitForRun(accepted.runId)
  assert.deepEqual(completed.input, RUNTIME_SELL_SUBMISSION_INPUT,
    "The run record must preserve validated scenario input independently.")
  assert.deepEqual(completed.execution, execution,
    "The run record must preserve the graph replay sequence and selected event separately.")
  assert.equal(completed.status, "Completed",
    "The API-dispatched worker must complete graph execution.")
  assert.equal(completed.output.currentNodeId, "buy-submitted",
    "The worker must apply the selected graph transition in the production runtime.")
  assert.equal(completed.output.history[0].event.price, "2",
    "The selected external event must survive API validation, run storage and worker IPC.")
  assert.equal(completed.output.history[0].evidence.orders.some(({ side }) => side === "BUY"), true,
    "The API result must expose the actual production BUY order evidence.")
  await host.runner.close()
})

test("production graph branches own isolated broker, portfolio, event, store, clock and adapter state", async () => {
  const firstOptions = await createRecoverySellerHarvesterOptions({
    definition: DEFINITION,
    runId: "rs-graph-branch-one",
    input: RUNTIME_SELL_SUBMISSION_INPUT,
  })
  const secondOptions = await createRecoverySellerHarvesterOptions({
    definition: DEFINITION,
    runId: "rs-graph-branch-two",
    input: RUNTIME_SELL_SUBMISSION_INPUT,
  })
  const first = firstOptions.scenarioContext
  const second = secondOptions.scenarioContext
  const firstBroker = await firstOptions.brokerAdapterFactory()
  const secondBroker = await secondOptions.brokerAdapterFactory()

  assert.notEqual(first, second,
    "Each graph branch must receive a separately composed production runtime context.")
  assert.notEqual(first.brokerState, second.brokerState,
    "Branches must not share mutable broker order registries.")
  assert.notEqual(first.brokerState.canonicalOrdersByBrokerId, second.brokerState.canonicalOrdersByBrokerId,
    "Each branch must own its canonical broker-order map.")
  assert.notEqual(first.submissions, second.submissions,
    "Broker adapter submission history must be branch-local.")
  assert.notEqual(first.emitUserDataEvent, second.emitUserDataEvent,
    "User-data event streams must be independently composed.")
  assert.notEqual(first.store, second.store,
    "Operational-state stores must not be shared between branches.")
  assert.notEqual(first.now, second.now,
    "Each branch must own its deterministic runtime clock.")
  assert.notEqual(first.loggerRecords, second.loggerRecords,
    "Adapter diagnostics must remain branch-local.")

  const firstPortfolioBefore = (await firstBroker.getAccountSnapshot()).data
  const secondPortfolioBefore = (await secondBroker.getAccountSnapshot()).data
  first.applyFillToBalances({
    side: "BUY",
    quantity: { amount: "1" },
    quoteQuantity: { amount: "1" },
  })
  const firstPortfolioAfter = (await firstBroker.getAccountSnapshot()).data
  const secondPortfolioAfter = (await secondBroker.getAccountSnapshot()).data
  assert.notDeepEqual(firstPortfolioAfter.balances, firstPortfolioBefore.balances,
    "A production fill applied in one branch must mutate that branch's portfolio balances.")
  assert.deepEqual(secondPortfolioAfter.balances, secondPortfolioBefore.balances,
    "The same fill must not contaminate another branch's portfolio balances.")

  first.advanceClock(1_000)
  assert.notEqual(first.now(), second.now(),
    "Advancing one branch's clock must not advance another branch's clock.")
  first.submissions.push({ side: "BUY" })
  assert.equal(second.submissions.length, 0,
    "Mutating one branch's adapter state must not mutate another branch's adapter state.")
  first.brokerState.canonicalOrdersByBrokerId.set("branch-only-order", {})
  assert.equal(second.brokerState.canonicalOrdersByBrokerId.has("branch-only-order"), false,
    "A branch-local order must not appear in another branch's order registry.")
})
