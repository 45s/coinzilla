import assert from "node:assert/strict"
import test from "node:test"
import { defineScenario } from "./define-scenario.js"
import * as scenarioExecutionContract from "./execution-contract.js"
import {
  createScenarioExecutorRegistry,
  executeScenario,
} from "./execution-contract.js"

function definition(overrides = {}) {
  return defineScenario({
    id: "RS-TEST-EXECUTION-001",
    family: "RS-TEST",
    name: "shared execution contract scenario",
    priority: "P1",
    authority: ["test/domain-contract.md"],
    layer: "APPLICATION",
    configFields: [],
    covers: {
      rules: [],
      decisions: [],
      states: [],
      transitions: [],
      invariants: [],
    },
    given: {},
    when: [{ type: "execute" }],
    then: { completed: true },
    mustNot: ["invoke an undeclared executor"],
    subcases: [],
    implementation: [],
    test: null,
    status: "TEST-MAPPED",
    evidence: null,
    execution: {
      executorId: "recovery-seller.test-executor",
    },
    ...overrides,
  })
}

test("shared executor registry rejects malformed and duplicate bindings", () => {
  assert.throws(() => createScenarioExecutorRegistry({ bindings: {} }), /must be an array/)
  assert.throws(() => createScenarioExecutorRegistry({
    bindings: [{
      executorId: "bad",
      execute: "not a function",
    }],
  }), /requires an executorId and execute function/)
  assert.throws(() => createScenarioExecutorRegistry({
    bindings: [{
      executorId: "Invalid.ID",
      execute: () => ({}),
    }],
  }), /requires an executorId and execute function/)
  assert.throws(() => createScenarioExecutorRegistry({
    bindings: [{
      executorId: "recovery-seller.test-executor",
      execute: () => ({}),
      scenarioId: "RS-TEST-EXECUTION-001",
    }],
  }), /requires an executorId and execute function/)
  assert.throws(() => createScenarioExecutorRegistry({
    bindings: [
      {
        executorId: "duplicate",
        execute: () => ({}),
      },
      {
        executorId: "duplicate",
        execute: () => ({}),
      },
    ],
  }), /Duplicate scenario executor ID/)
})

test("shared execution resolves the definition executor and returns a structured result", async () => {
  const scenario = definition()
  let received
  const executorRegistry = createScenarioExecutorRegistry({
    bindings: [{
      executorId: "recovery-seller.test-executor",
      execute: async (input) => {
        received = input
        return { accepted: true }
      },
    }],
  })
  const result = await executeScenario({
    definition: scenario,
    executorRegistry,
    runId: "run-1",
    input: { quantity: "1" },
    context: { accountId: "offline-account" },
  })
  assert.equal(received.definition, scenario)
  assert.equal(received.runId, "run-1")
  assert.deepEqual(received.input, { quantity: "1" })
  assert.deepEqual(received.context, { accountId: "offline-account" })
  assert.deepEqual(result, {
    runId: "run-1",
    scenarioId: scenario.id,
    executorId: "recovery-seller.test-executor",
    status: "COMPLETED",
    output: { accepted: true },
  })
})

test("shared executor registry accepts only a function-valued Harvester options factory", () => {
  assert.throws(() => createScenarioExecutorRegistry({
    bindings: [{
      executorId: "recovery-seller.test-executor",
      execute: () => ({}),
      createHarvesterOptions: {},
    }],
  }), /requires an executorId and execute function/)
})

test("application scenario executors run inside the production Harvester runtime", async () => {
  const scenario = definition()
  const lifecycle = []
  const harvester = Object.freeze({
    stop: async () => {
      lifecycle.push("stop")
    },
  })
  const executorRegistry = createScenarioExecutorRegistry({
    bindings: [{
      executorId: "recovery-seller.test-executor",
      createHarvesterOptions: async ({ definition: receivedDefinition, runId, input }) => {
        lifecycle.push("options")
        assert.equal(receivedDefinition, scenario,
          "The runtime options factory must receive the exact canonical scenario definition.")
        assert.equal(runId, "run-harvester")
        assert.deepEqual(input, { quantity: "5" })
        return { runtimeSessionId: runId }
      },
      execute: async ({ context }) => {
        assert.equal(context.harvester, harvester,
          "The scenario executor must receive the production runtime returned by startHarvester().")
        assert.deepEqual(context.scenarioContext, { broker: "simulation" },
          "The scenario executor must receive the run-local simulation ports without the bootstrap importing them.")
        assert.deepEqual(context.accountId, "offline-account")
        assert.equal(Object.hasOwn(context, "harvesterScenarioOrchestrator"), false,
          "The internal orchestration hook must not leak into scenario execution.")
        lifecycle.push("execute")
        return { accepted: true }
      },
    }],
  })
  const result = await executeScenario({
    definition: scenario,
    executorRegistry,
    runId: "run-harvester",
    input: { quantity: "5" },
    context: {
      accountId: "offline-account",
      harvesterScenarioOrchestrator: async ({ harvesterOptions, executeScenario: run }) => {
        lifecycle.push(["start", harvesterOptions])
        const output = await run({
          harvester,
          scenarioContext: { broker: "simulation" },
        })
        await harvester.stop()
        return output
      },
    },
  })

  assert.deepEqual(result.output, { accepted: true },
    "The shared execution contract must return the production scenario executor output.")
  assert.deepEqual(lifecycle, [
    "options",
    ["start", { runtimeSessionId: "run-harvester" }],
    "execute",
    "stop",
  ], "The production runtime must surround the canonical scenario execution.")
})

test("shared execution fails closed for missing executors and invalid declarations", async () => {
  const emptyRegistry = createScenarioExecutorRegistry()
  await assert.rejects(
    executeScenario({
      definition: definition(),
      executorRegistry: emptyRegistry,
      runId: "run-2",
    }),
    /No scenario executor is registered/,
  )
  await assert.rejects(
    executeScenario({
      definition: definition({ execution: undefined }),
      executorRegistry: emptyRegistry,
      runId: "run-2",
    }),
    /requires a canonical definition with execution.executorId/,
  )
})

test("shared execution observes cancellation before and after executor invocation", async () => {
  const controller = new AbortController()
  controller.abort()
  const executorRegistry = createScenarioExecutorRegistry({
    bindings: [{
      executorId: "recovery-seller.test-executor",
      execute: () => ({
        accepted: true,
      }),
    }],
  })
  await assert.rejects(
    executeScenario({
      definition: definition(),
      executorRegistry,
      runId: "run-3",
      signal: controller.signal,
    }),
    /cancelled before executor invocation/,
  )

  const duringExecution = new AbortController()
  const cancellingRegistry = createScenarioExecutorRegistry({
    bindings: [{
      executorId: "recovery-seller.test-executor",
      execute: () => {
        duringExecution.abort()
        return {
          accepted: true,
        }
      },
    }],
  })
  await assert.rejects(
    executeScenario({
      definition: definition(),
      executorRegistry: cancellingRegistry,
      runId: "run-3-during",
      signal: duringExecution.signal,
    }),
    /cancelled during executor invocation/,
  )
})

test("shared execution rejects invalid executor results", async () => {
  const invalidRegistry = createScenarioExecutorRegistry({
    bindings: [{
      executorId: "recovery-seller.test-executor",
      execute: () => "invalid",
    }],
  })
  await assert.rejects(
    executeScenario({
      definition: definition(),
      executorRegistry: invalidRegistry,
      runId: "run-4",
    }),
    /must return a plain result object/,
  )
})


function freezeScenarioTree(value) {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) {
      freezeScenarioTree(child)
    }
    Object.freeze(value)
  }
  return value
}

test("shared execution rejects a shallow-frozen lookalike with mutable nested definition data", async () => {
  const canonical = definition()
  const lookalike = Object.freeze({
    ...canonical,
    given: {
      nested: {
        mutable: true,
      },
    },
  })
  const executorRegistry = createScenarioExecutorRegistry({
    bindings: [{
      executorId: "recovery-seller.test-executor",
      execute: () => ({ accepted: true }),
    }],
  })
  await assert.rejects(
    executeScenario({
      definition: lookalike,
      executorRegistry,
      runId: "run-shallow-lookalike",
    }),
    /canonical definition with execution.executorId/,
    "A shallow-frozen scenario lookalike must not cross the canonical immutable-definition boundary.",
  )
})

test("shared execution rejects a deeply frozen object that was not created by defineScenario", async () => {
  const forgedDefinition = freezeScenarioTree(structuredClone(definition()))
  const executorRegistry = createScenarioExecutorRegistry({
    bindings: [{
      executorId: "recovery-seller.test-executor",
      execute: () => ({ accepted: true }),
    }],
  })
  await assert.rejects(
    executeScenario({
      definition: forgedDefinition,
      executorRegistry,
      runId: "run-forged-definition",
    }),
    /canonical definition with execution.executorId/,
    "Deep freezing alone must not allow a hand-built object to impersonate a canonical factory definition.",
  )
})

const GRAPH_EXECUTION_GRAPH = {
  startNodeId: "orders-open",
  maxTransitions: 4,
  nodes: [
    {
      id: "orders-open",
      kind: "STATE",
    },
    {
      id: "buy-filled",
      kind: "CHECKPOINT",
    },
    {
      id: "completed",
      kind: "TERMINAL",
    },
  ],
  transitions: [
    {
      id: "buy-first",
      from: "orders-open",
      to: "buy-filled",
      eventType: "BUY_FILLED",
    },
    {
      id: "buy-to-complete",
      from: "buy-filled",
      to: "completed",
      eventType: "SELL_FILLED",
    },
  ],
}

function createGraphExecutorRegistry({
  applyGraphEvent,
  captureGraphEvidence,
  evaluateGraphGuard,
} = {}) {
  return Object.freeze({
    resolve: () => async () => ({
      accepted: true,
    }),
    resolveHarvesterOptions: () => async ({ runId }) => ({
      runtimeSessionId: runId,
    }),
    resolveGraphEventHandler: () => applyGraphEvent,
    resolveGraphEvidenceHandler: () => captureGraphEvidence,
    resolveGraphGuardEvaluator: () => evaluateGraphGuard,
  })
}

function createGraphExecutionContext({ lifecycle }) {
  const harvester = Object.freeze({
    stop: async () => {
      lifecycle.push("stop")
    },
  })
  return {
    accountId: "offline-account",
    harvesterScenarioOrchestrator: async ({ harvesterOptions, executeScenario: run }) => {
      lifecycle.push(["start", harvesterOptions])
      const output = await run({
        harvester,
        scenarioContext: {
          broker: "simulation",
        },
      })
      await harvester.stop()
      return output
    },
  }
}

function assertGraphLifecycle({ lifecycle, runId }) {
  assert.deepEqual(lifecycle, [
    ["start", {
      runtimeSessionId: runId,
    }],
    "stop",
  ])
}

test("shared executor registry exposes graph event, evidence and guard ports", () => {
  const applyGraphEvent = async () => ({ accepted: true })
  const captureGraphEvidence = async () => ({ verified: true })
  const evaluateGraphGuard = async () => true
  const registry = createScenarioExecutorRegistry({
    bindings: [{
      executorId: "recovery-seller.test-executor",
      execute: async () => ({ accepted: true }),
      applyGraphEvent,
      captureGraphEvidence,
      evaluateGraphGuard,
    }],
  })

  assert.equal(registry.resolveGraphEventHandler("recovery-seller.test-executor"), applyGraphEvent)
  assert.equal(registry.resolveGraphEvidenceHandler("recovery-seller.test-executor"), captureGraphEvidence)
  assert.equal(registry.resolveGraphGuardEvaluator("recovery-seller.test-executor"), evaluateGraphGuard)
})

test("shared graph execution replays a prefix and applies one manual event inside production Harvester", async () => {
  const lifecycle = []
  const appliedEvents = []
  const result = await scenarioExecutionContract.executeScenarioGraph({
    definition: definition({
      graph: GRAPH_EXECUTION_GRAPH,
    }),
    executorRegistry: createGraphExecutorRegistry({
      applyGraphEvent: async ({ event, transition, context }) => {
        appliedEvents.push({
          transitionId: transition.id,
          eventType: event.type,
          hasProductionRuntime: context.harvester !== undefined,
          simulationBroker: context.scenarioContext.broker,
        })
        return {
          decision: `${event.type}_ACCEPTED`,
        }
      },
      captureGraphEvidence: async ({ result: productionResult, toNodeId }) => ({
        decision: productionResult.decision,
        actualNodeId: toNodeId,
        independentlyVerified: true,
      }),
      evaluateGraphGuard: async () => true,
    }),
    runId: "graph-manual-run",
    input: {
      quantity: "5",
    },
    context: createGraphExecutionContext({ lifecycle }),
    replaySequence: [{
      transitionId: "buy-first",
      event: {
        type: "BUY_FILLED",
      },
    }],
    nextStep: {
      transitionId: "buy-to-complete",
      event: {
        type: "SELL_FILLED",
      },
    },
  })
  assert.equal(result.status, "COMPLETED")
  assert.equal(result.output.currentNodeId, "completed")
  assert.equal(result.output.history.length, 2)
  assert.equal(result.output.history[1].evidence.independentlyVerified, true)
  assert.deepEqual(appliedEvents.map(({ transitionId }) => transitionId), [
    "buy-first",
    "buy-to-complete",
  ])
  assert.equal(appliedEvents.every((event) => event.hasProductionRuntime), true)
  assert.equal(appliedEvents.every((event) => event.simulationBroker === "simulation"), true)
  assertGraphLifecycle({
    lifecycle,
    runId: "graph-manual-run",
  })
})

test("shared graph execution runs the same canonical graph automatically for HSR", async () => {
  const result = await scenarioExecutionContract.executeScenarioGraph({
    definition: definition({
      graph: GRAPH_EXECUTION_GRAPH,
    }),
    executorRegistry: createGraphExecutorRegistry({
      applyGraphEvent: async ({ event }) => ({
        decision: `${event.type}_ACCEPTED`,
      }),
      captureGraphEvidence: async ({ toNodeId }) => ({
        actualNodeId: toNodeId,
        verified: true,
      }),
      evaluateGraphGuard: async () => true,
    }),
    runId: "graph-automatic-run",
    automatic: true,
    selectTransition: async ({ availableTransitions }) => availableTransitions[0].id,
    createEvent: async ({ transition }) => ({
      type: transition.eventType,
    }),
    context: createGraphExecutionContext({
      lifecycle: [],
    }),
  })

  assert.equal(result.status, "COMPLETED")
  assert.deepEqual(result.output.path, [
    "orders-open",
    "buy-filled",
    "completed",
  ])
})

test("shared graph execution fails closed without a production event/evidence binding", async () => {
  const registry = createGraphExecutorRegistry({
    applyGraphEvent: async () => ({ accepted: true }),
  })
  await assert.rejects(
    scenarioExecutionContract.executeScenarioGraph({
      definition: definition({
        graph: GRAPH_EXECUTION_GRAPH,
      }),
      executorRegistry: registry,
      runId: "graph-missing-evidence",
      context: createGraphExecutionContext({
        lifecycle: [],
      }),
    }),
    /graph evidence handler/,
  )
})
