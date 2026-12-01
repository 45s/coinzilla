import assert from "node:assert/strict"
import test from "node:test"
import { defineScenario } from "./define-scenario.js"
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
