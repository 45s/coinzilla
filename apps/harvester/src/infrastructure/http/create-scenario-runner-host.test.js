import test from "node:test"
import assert from "node:assert/strict"
import { createScenarioRunnerHost } from "./create-scenario-runner-host.js"
import { createProcessScenarioAdapter } from "../scenario-runner/create-process-scenario-adapter.js"
import { createNodeGuardedSimulationLauncher } from "../scenario-runner/create-node-guarded-simulation-launcher.js"

const INPUT_SCHEMA = Object.freeze({
  type: "object",
  properties: {
    symbol: { type: "string" },
  },
  required: ["symbol"],
  additionalProperties: false,
})

function createScenario({ id,
   defaultInput,
   input,
   graph,
   given,
   when,
   then,
   nextScenarioId,
   nextScenarioIds }) {
  return {
    id,
    name: id,
    layer: "APPLICATION",
    status: "ACTIVE",
    executionStatus: "EXECUTABLE",
    executable: true,
    inputSchema: INPUT_SCHEMA,
    ...(defaultInput === undefined ? {} : { defaultInput }),
    ...(input === undefined ? {} : { input }),
    ...(graph === undefined ? {} : { graph }),
    ...(given === undefined ? {} : { given }),
    ...(when === undefined ? {} : { when }),
    ...(then === undefined ? {} : { then }),
    ...(nextScenarioId === undefined ? {} : { nextScenarioId }),
    ...(nextScenarioIds === undefined ? {} : { nextScenarioIds }),
  }
}

function createHost({ scenarios }) {
  return createScenarioRunnerHost({
    adapters: [createProcessScenarioAdapter({
      strategyId: "HSR-default-input-test",
      spawnSandboxedWorker: createNodeGuardedSimulationLauncher(),
    })],
    strategyRegistrations: [{
      strategyId: "HSR-default-input-test",
      strategyKey: "HSR_DEFAULT_INPUT_TEST",
      strategyName: "HSR default input test",
      scenarios,
    }],
  })
}

test("Scenario Runner catalog preserves canonical defaultInput and falls back to input", async () => {
  const canonicalDefault = { symbol: "BTCUSDT" }
  const legacyInput = { symbol: "ETHUSDT" }
  const fallbackInput = { symbol: "DOGEUSDT" }
  const host = createHost({
    scenarios: [
      createScenario({
        id: "DEFAULT-INPUT-PREFERRED",
        defaultInput: canonicalDefault,
        input: legacyInput,
      }),
      createScenario({
        id: "INPUT-FALLBACK",
        input: fallbackInput,
      }),
    ],
  })

  try {
    const [preferred, fallback] = host.catalog[0].scenarios
    assert.deepEqual(preferred.defaultInput, canonicalDefault,
      "The public DSR/HSR catalogue must prefer the canonical defaultInput field.")
    assert.notStrictEqual(preferred.defaultInput, canonicalDefault,
      "The catalogue must clone caller-owned default input.")
    assert.ok(Object.isFrozen(preferred.defaultInput),
      "The canonical default input snapshot must be immutable.")
    assert.deepEqual(fallback.defaultInput, fallbackInput,
      "Existing Conservative-style input fields must remain supported as the default input.")
    assert.notStrictEqual(fallback.defaultInput, fallbackInput,
      "Fallback input must also be cloned before it is exposed.")
  } finally {
    await host.runner.close()
  }
})


test("Scenario Runner catalog publishes an immutable validated canonical graph", async () => {
  const graph = {
    startNodeId: "start",
    maxTransitions: 1,
    nodes: [
      { id: "start",
         kind: "STATE" },
      { id: "done",
         kind: "TERMINAL" },
    ],
    transitions: [
      { id: "advance",
         from: "start",
         to: "done",
         eventType: "MARKET_TICK" },
    ],
  }
  const host = createHost({
    scenarios: [createScenario({
      id: "GRAPH-CATALOG",
      defaultInput: { symbol: "BTCUSDT" },
      graph,
    })],
  })
  try {
    const [published] = host.catalog[0].scenarios
    assert.deepEqual(published.graph, graph)
    assert.notStrictEqual(published.graph, graph)
    assert.ok(Object.isFrozen(published.graph))
    assert.ok(Object.isFrozen(published.graph.nodes[0]))
    assert.throws(() => {
      published.graph.nodes[0].id = "mutated"
    }, TypeError)
  } finally {
    await host.runner.close()
  }
})

test("Scenario Runner catalog publishes immutable Given, When and Then scenario steps", async () => {
  const given = { portfolio: { quantity: "2.5" } }
  const when = [{
    type: "BUY_FILL",
    quantity: "1.25",
  }]
  const then = {
    portfolio: { quantity: "3.75" },
    forbidden: ["live order"],
  }
  const host = createHost({
    scenarios: [createScenario({
      id: "SCENARIO-REVIEW-STEPS",
      defaultInput: { symbol: "BTCUSDT" },
      given,
      when,
      then,
    })],
  })

  try {
    const [published] = host.catalog[0].scenarios
    assert.deepEqual(published.given, given,
      "The read-only DSR catalogue must expose the canonical Given state.")
    assert.deepEqual(published.when, when,
      "The read-only DSR catalogue must expose the canonical ordered When steps.")
    assert.deepEqual(published.then, then,
      "The read-only DSR catalogue must expose the canonical Then outcome.")
    assert.notStrictEqual(published.given, given,
      "The public catalogue must not expose mutable references to canonical Given data.")
    assert.ok(Object.isFrozen(published.given) && Object.isFrozen(published.when) && Object.isFrozen(published.then),
      "Published scenario steps must be immutable snapshots.")
  } finally {
    await host.runner.close()
  }
})

test("Scenario Runner catalog publishes the canonical next-scenario link", async () => {
  const host = createHost({
    scenarios: [
      createScenario({
        id: "GRAPH-FIRST",
        defaultInput: { symbol: "BTCUSDT" },
        nextScenarioId: "GRAPH-SECOND",
      }),
      createScenario({
        id: "GRAPH-SECOND",
        defaultInput: { symbol: "BTCUSDT" },
      }),
    ],
  })

  try {
    const [published] = host.catalog[0].scenarios
    assert.equal(published.nextScenarioId, "GRAPH-SECOND",
      "The public DSR catalogue must preserve the canonical next-scenario relationship.")
  } finally {
    await host.runner.close()
  }
})

test("Scenario Runner catalog rejects next-scenario links outside the strategy registration", () => {
  assert.throws(() => createHost({
    scenarios: [createScenario({
      id: "GRAPH-ORPHAN",
      defaultInput: { symbol: "BTCUSDT" },
      nextScenarioId: "NOT-IN-THIS-STRATEGY",
    })],
  }), /Unknown next scenario/)
})

test("Scenario Runner catalog publishes all canonical next-scenario branches", async () => {
  const host = createHost({
    scenarios: [
      createScenario({
        id: "GRAPH-FIRST",
        defaultInput: { symbol: "BTCUSDT" },
        nextScenarioId: "GRAPH-SECOND",
        nextScenarioIds: ["GRAPH-THIRD"],
      }),
      createScenario({
        id: "GRAPH-SECOND",
        defaultInput: { symbol: "BTCUSDT" },
      }),
      createScenario({
        id: "GRAPH-THIRD",
        defaultInput: { symbol: "BTCUSDT" },
      }),
    ],
  })

  try {
    const [published] = host.catalog[0].scenarios
    assert.equal(published.nextScenarioId, "GRAPH-SECOND",
      "The existing full-fill continuation must remain published.")
    assert.deepEqual(published.nextScenarioIds, ["GRAPH-THIRD"],
      "The public DSR catalogue must publish the additional partial-fill branch.")
    assert.ok(Object.isFrozen(published.nextScenarioIds),
      "The public branch list must be an immutable snapshot.")
  } finally {
    await host.runner.close()
  }
})

test("Scenario Runner catalog rejects an unknown target in the next-scenario branch list", () => {
  assert.throws(() => createHost({
    scenarios: [createScenario({
      id: "GRAPH-ORPHAN-BRANCH",
      defaultInput: { symbol: "BTCUSDT" },
      nextScenarioIds: ["NOT-IN-THIS-STRATEGY"],
    })],
  }), /Unknown next scenario/)
})

test("Scenario Runner host does not trust caller-supplied isolation booleans", async () => {
  const host = createScenarioRunnerHost({
    adapters: [{
      strategyId: "HSR-forged-isolation-test",
      executionMode: "simulation-only",
      osSandboxVerified: true,
      simulationBoundaryVerified: true,
      execute: async () => ({
        passed: true,
        trace: [],
      }),
      cancel: async () => true,
    }],
    strategyRegistrations: [{
      strategyId: "HSR-forged-isolation-test",
      strategyKey: "HSR_FORGED_ISOLATION_TEST",
      strategyName: "Forged isolation test",
      scenarios: [createScenario({
        id: "MUST-REMAIN-BLOCKED",
        defaultInput: { symbol: "BTCUSDT" },
      })],
    }],
  })

  try {
    const [scenario] = host.catalog[0].scenarios
    assert.equal(scenario.executable, false,
      "A plain adapter must not become executable by setting public isolation booleans.")
    assert.equal(scenario.executionStatus, "BLOCKED",
      "Unverified adapter isolation must be represented as a blocked scenario.")
    assert.ok(scenario.readinessReasons.some((reason) => /trusted process-adapter factory/i.test(reason)),
      "The catalogue must explain that the adapter has no factory-verified isolation proof.")
  } finally {
    await host.runner.close()
  }
})


test("Scenario Runner catalog rejects malformed next-scenario branch metadata", () => {
  for (const nextScenarioIds of [null, [], [" "]]) {
    assert.throws(() => createHost({
      scenarios: [createScenario({
        id: "GRAPH-INVALID-BRANCH",
        defaultInput: { symbol: "BTCUSDT" },
        nextScenarioIds,
      })],
    }), /Invalid next-scenario branch links/)
  }
})

test("Scenario Runner catalog rejects duplicate and self-referencing branch targets", () => {
  assert.throws(() => createHost({
    scenarios: [
      createScenario({
        id: "GRAPH-DUPLICATE-BRANCH",
        defaultInput: { symbol: "BTCUSDT" },
        nextScenarioId: "GRAPH-BRANCH-TARGET",
        nextScenarioIds: ["GRAPH-BRANCH-TARGET"],
      }),
      createScenario({
        id: "GRAPH-BRANCH-TARGET",
        defaultInput: { symbol: "BTCUSDT" },
      }),
    ],
  }), /Duplicate next-scenario link/)

  assert.throws(() => createHost({
    scenarios: [createScenario({
      id: "GRAPH-SELF-BRANCH",
      defaultInput: { symbol: "BTCUSDT" },
      nextScenarioIds: ["GRAPH-SELF-BRANCH"],
    })],
  }), /cannot link to itself/)
})
