import assert from "node:assert/strict"
import test from "node:test"
import { defineScenario } from "../shared/define-scenario.js"
import {
  executeRecoverySellerRunnerScenario,
  getRecoverySellerRunnerCatalog,
} from "./runner-adapter.js"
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
