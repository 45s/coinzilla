import assert from "node:assert/strict"
import test from "node:test"
import { defineScenario } from "./define-scenario.js"

function validScenario(overrides = {}) {
  return {
    id: "RS-TEST-FACTORY-001",
    family: "RS-TEST",
    name: "a valid shared scenario definition",
    priority: "P1",
    authority: [
      "test/domain-contract.md",
    ],
    layer: "APPLICATION",
    configFields: [
      "RS_PAIR.orderQuantity",
    ],
    covers: {
      rules: ["RS_TEST_RULE"],
      decisions: [],
      states: [],
      transitions: [],
      invariants: [],
    },
    given: {
      startingBalance: "10",
    },
    when: [{
      type: "evaluate",
      inputKey: "startingBalance",
    }],
    then: {
      accepted: true,
    },
    mustNot: [
      "mutate authoritative state during a pure evaluation",
    ],
    subcases: [],
    implementation: [
      "src/example.js",
    ],
    test: {
      file: "test/example.test.js",
      title: "runs the example",
    },
    status: "TEST-MAPPED",
    evidence: null,
    ...overrides,
  }
}

test("defineScenario returns a deeply immutable plain definition without freezing caller input", () => {
  const source = validScenario({
    nested: {
      facts: ["one"],
    },
  })
  const definition = defineScenario(source)
  assert.equal(Object.isFrozen(definition), true)
  assert.equal(Object.isFrozen(definition.given), true)
  assert.equal(Object.isFrozen(definition.when), true)
  assert.equal(Object.isFrozen(definition.when[0]), true)
  assert.equal(Object.isFrozen(definition.nested.facts), true)
  assert.equal(Object.isFrozen(source), false)
  assert.equal(Object.isFrozen(source.nested), false)
  source.nested.facts.push("two")
  assert.deepEqual(definition.nested.facts, ["one"])
})

test("defineScenario preserves own __proto__ data properties without mutating cloned prototypes", () => {
  const nested = {}
  Object.defineProperty(nested, "__proto__", {
    value: {
      isDeclarativeData: true,
    },
    enumerable: true,
  })
  const definition = defineScenario(validScenario({
    nested,
  }))

  assert.equal(Object.hasOwn(definition.nested, "__proto__"), true)
  const protoData = Object.getOwnPropertyDescriptor(definition.nested, "__proto__").value
  assert.deepEqual(protoData, {
    isDeclarativeData: true,
  })
  assert.equal(Object.getPrototypeOf(definition.nested), Object.prototype)
  assert.equal(Object.isFrozen(protoData), true)
  assert.equal(Object.getPrototypeOf(nested), Object.prototype)
})

test("defineScenario normalizes Conservative aliases into the shared canonical envelope", () => {
  const coverage = {
    requirements: [],
    criticalBehaviors: [],
    rules: [],
    decisions: [],
    states: [],
    transitions: [],
    invariants: [],
  }
  const definition = defineScenario({
    id: "CON-TEST-001",
    family: "CG-conservative",
    title: "a Conservative definition using the shared contract",
    priority: "P0",
    authority: [
      "apps/harvester/docs/strategies/conservative/conservative-domain-specification.md",
    ],
    layer: "APPLICATION",
    configFields: [],
    covers: coverage,
    category: "test",
    preconditions: ["the market is available"],
    initialState: {
      portfolio: "empty",
    },
    inputEvents: [{
      eventType: "MARKET_SNAPSHOT",
    }],
    expectedState: {
      portfolio: "unchanged",
    },
    expectedSideEffects: {
      brokerSubmission: false,
    },
    invariants: [
      "evaluation is side-effect free",
    ],
    subcases: [],
    implementation: [],
    test: null,
    evidence: null,
    status: "SPECIFIED",
  })
  assert.equal(definition.id, "CON-TEST-001")
  assert.equal(definition.name, definition.title)
  assert.deepEqual(definition.given, definition.initialState)
  assert.deepEqual(definition.when, definition.inputEvents)
  assert.deepEqual(definition.then, definition.expectedState)
  assert.deepEqual(definition.mustNot, definition.invariants)
  assert.equal(Object.isFrozen(definition), true)
})

test("defineScenario rejects malformed identity, metadata and behavior contract", () => {
  const duplicateSubcases = [
    {
      id: "duplicate",
      description: "first case",
    },
    {
      id: "duplicate",
      description: "second case",
    },
  ]
  const duplicateCoverage = {
    rules: ["DUPLICATE", "DUPLICATE"],
  }
  assert.throws(() => defineScenario(null), /plain object/)
  assert.throws(() => defineScenario([]), /plain object/)
  assert.throws(() => defineScenario(validScenario({ id: "bad id" })), /stable uppercase identifier/)
  assert.throws(() => defineScenario(validScenario({ name: "" })), /non-empty name/)
  assert.throws(() => defineScenario(validScenario({ family: "" })), /family identifier/)
  assert.throws(() => defineScenario(validScenario({ authority: [] })), /authority/)
  assert.throws(() => defineScenario(validScenario({ layer: "application" })), /layer/)
  assert.throws(() => defineScenario(validScenario({ priority: "P9" })), /priority/)
  assert.throws(() => defineScenario(validScenario({ when: [] })), /non-empty When/)
  assert.throws(() => defineScenario(validScenario({ then: null })), /Then object/)
  assert.throws(() => defineScenario(validScenario({ mustNot: [""] })), /mustNot/)
  const invalidCoverage = {
    rules: ["bad id"],
  }
  assert.throws(() => defineScenario(validScenario({ covers: invalidCoverage })), /covers.rules/)
  assert.throws(() => defineScenario(validScenario({ covers: duplicateCoverage })), /duplicate identifiers/)
  assert.throws(() => defineScenario(validScenario({ subcases: duplicateSubcases })), /unique valid id/)
})

test("defineScenario validates execution declarations and readiness consistency", () => {
  const blockedReadiness = [
    "missing isolated persistence adapter",
  ]
  assert.throws(() => defineScenario(validScenario({ executable: true })), /resolved executor/)
  const invalidExecutor = {
    executorId: "",
  }
  assert.throws(() => defineScenario(validScenario({ execution: invalidExecutor })), /valid executorId/)
  const extraExecutorField = {
    executorId: "valid.id",
    extra: true,
  }
  assert.throws(() => defineScenario(validScenario({
    execution: extraExecutorField,
  })), /only a valid executorId/)
  assert.throws(() => defineScenario(validScenario({ executable: false })), /readinessReasons/)
  const executableWithCaveats = defineScenario(validScenario({
    executable: true,
    execution: {
      executorId: "example.executor",
    },
    readinessReasons: ["the offline fixture does not prove durable production persistence"],
  }))
  assert.equal(executableWithCaveats.executable, true)
  assert.throws(() => defineScenario(validScenario({
    executable: true,
    status: "BLOCKED",
    execution: {
      executorId: "example.executor",
    },
  })), /EXECUTABLE readiness/)
  const blocked = defineScenario(validScenario({
    executable: false,
    execution: {
      executorId: "example.executor",
    },
    readinessReasons: blockedReadiness,
  }))
  assert.equal(blocked.executable, false)
})

function createQuantitySchema() {
  return {
    type: "object",
    required: ["quantity"],
    additionalProperties: false,
    properties: {
      quantity: {
        type: "string",
        pattern: "^[0-9]+$",
      },
    },
  }
}

test("defineScenario validates supported JSON Schema shape", () => {
  const invalidSchema = {
    type: "object",
    required: [],
    additionalProperties: false,
    properties: {
      quantity: {
        type: "string",
        pattern: "[",
      },
    },
  }
  assert.throws(() => defineScenario(validScenario({
    inputSchema: {
      type: "object",
    },
  })), /inputSchema is invalid/)
  assert.throws(() => defineScenario(validScenario({
    inputSchema: invalidSchema,
  })), /inputSchema is invalid/)
})

test("defineScenario validates input and default input against its schema", () => {
  const schema = createQuantitySchema()
  assert.throws(() => defineScenario(validScenario({
    inputSchema: schema,
    defaultInput: {
      quantity: "x",
    },
  })), /input\/defaultInput is invalid/)
  assert.throws(() => defineScenario(validScenario({
    input: {
      quantity: "x",
    },
  })), /require inputSchema/)
  assert.throws(() => defineScenario(validScenario({
    defaultInput: {
      quantity: "1",
    },
  })), /require inputSchema/)
  const valid = defineScenario(validScenario({
    inputSchema: schema,
    input: {
      quantity: "10",
    },
    defaultInput: {
      quantity: "20",
    },
  }))
  assert.deepEqual(valid.input, {
    quantity: "10",
  })
  assert.deepEqual(valid.defaultInput, {
    quantity: "20",
  })
})

test("defineScenario rejects executable values, accessors and non-plain nested objects", () => {
  const accessor = validScenario()
  Object.defineProperty(accessor, "computed", {
    enumerable: true,
    get: () => "unsafe",
  })
  assert.throws(() => defineScenario(validScenario({
    nested: {
      callback() {},
    },
  })), /declarative data/)
  assert.throws(() => defineScenario(validScenario({
    nested: new Date(),
  })), /plain objects and arrays/)
  assert.throws(() => defineScenario(accessor), /data properties/)
})

test("defineScenario preserves optional undefined facts and safely clones cyclic declarative facts", () => {
  const facts = {}
  facts.self = facts
  const definition = defineScenario(validScenario({
    optionalFact: undefined,
    facts,
  }))
  assert.equal(Object.hasOwn(definition, "optionalFact"), true)
  assert.equal(definition.optionalFact, undefined)
  assert.equal(Object.isFrozen(definition.facts), true)
  assert.equal(definition.facts.self, definition.facts)
})



const GRAPH_NODES = [
  {
    id: "orders-open",
    kind: "STATE",
  },
  {
    id: "buy-filled",
    kind: "CHECKPOINT",
  },
  {
    id: "sell-filled",
    kind: "CHECKPOINT",
  },
  {
    id: "retry",
    kind: "EVENT",
  },
  {
    id: "completed",
    kind: "TERMINAL",
  },
]

const GRAPH_TRANSITIONS = [
  {
    id: "buy-first",
    from: "orders-open",
    to: "buy-filled",
    eventType: "BUY_FILLED",
  },
  {
    id: "sell-first",
    from: "orders-open",
    to: "sell-filled",
    eventType: "SELL_FILLED",
  },
  {
    id: "buy-to-complete",
    from: "buy-filled",
    to: "completed",
    eventType: "SELL_FILLED",
  },
  {
    id: "sell-to-complete",
    from: "sell-filled",
    to: "completed",
    eventType: "BUY_FILLED",
  },
  {
    id: "retry-loop",
    from: "retry",
    to: "retry",
    eventType: "RETRY",
  },
  {
    id: "retry-complete",
    from: "retry",
    to: "completed",
    eventType: "CONTINUE",
  },
  {
    id: "orders-to-retry",
    from: "orders-open",
    to: "retry",
    eventType: "RECONCILE",
  },
]

const VALID_GRAPH = {
  startNodeId: "orders-open",
  maxTransitions: 8,
  nodes: GRAPH_NODES,
  transitions: GRAPH_TRANSITIONS,
}

function defineWithGraph(graph) {
  return defineScenario(validScenario({ graph }))
}

const DUPLICATE_NODE_GRAPH = {
  ...VALID_GRAPH,
  nodes: [
    ...GRAPH_NODES,
    {
      id: "orders-open",
      kind: "STATE",
    },
  ],
}

const UNKNOWN_TARGET_GRAPH = {
  ...VALID_GRAPH,
  transitions: [
    ...GRAPH_TRANSITIONS,
    {
      id: "broken-reference",
      from: "orders-open",
      to: "missing",
      eventType: "BROKEN",
    },
  ],
}

const UNREACHABLE_NODE_GRAPH = {
  ...VALID_GRAPH,
  nodes: [
    ...GRAPH_NODES,
    {
      id: "unreachable",
      kind: "STATE",
    },
  ],
}

const MISSING_TERMINAL_GRAPH = {
  ...VALID_GRAPH,
  nodes: GRAPH_NODES.map((node) => node.id === "completed"
    ? {
      ...node,
      kind: "STATE",
    }
    : node),
}

test("defineScenario preserves immutable directed graphs with branching, convergence and bounded cycles", () => {
  const scenario = defineWithGraph(VALID_GRAPH)
  assert.deepEqual(scenario.graph, VALID_GRAPH,
    "The canonical definition must preserve a directed graph with branching, convergence and a bounded cycle.")
  assert.equal(Object.isFrozen(scenario.graph.nodes[0]), true,
    "Every graph node must be immutable after canonical scenario creation.")
  assert.equal(Object.isFrozen(scenario.graph.transitions[0]), true,
    "Every graph transition must be immutable after canonical scenario creation.")
  assert.deepEqual(scenario.when, [{
    type: "evaluate",
    inputKey: "startingBalance",
  }],
    "The graph extension must preserve the existing ordered Given/When/Then scenario contract.")
})


const GRAPH_PATH_SUBCASES = [
  {
    id: "buy-first",
    description: "Fill the BUY before the SELL",
    graphSteps: [
      {
        transitionId: "buy-first",
        event: {
          type: "BUY_FILLED",
        },
      },
      {
        transitionId: "buy-to-complete",
        event: {
          type: "SELL_FILLED",
        },
      },
    ],
    then: {
      bothOrdersFilled: true,
    },
  },
  {
    id: "sell-first",
    description: "Fill the SELL before the BUY",
    graphSteps: [
      {
        transitionId: "sell-first",
        event: {
          type: "SELL_FILLED",
        },
      },
      {
        transitionId: "sell-to-complete",
        event: {
          type: "BUY_FILLED",
        },
      },
    ],
    then: {
      bothOrdersFilled: true,
    },
  },
]

test("defineScenario validates and freezes required graph path subcases", () => {
  const scenario = defineScenario(validScenario({
    graph: VALID_GRAPH,
    subcases: GRAPH_PATH_SUBCASES,
  }))

  assert.deepEqual(scenario.subcases, GRAPH_PATH_SUBCASES)
  assert.equal(Object.isFrozen(scenario.subcases), true)
  assert.equal(Object.isFrozen(scenario.subcases[0].graphSteps[0].event), true)
})

function assertInvalidGraphPathSubcase({ subcase, expectedError }) {
  assert.throws(() => defineScenario(validScenario({
    graph: VALID_GRAPH,
    subcases: [subcase],
  })), expectedError)
}

test("defineScenario rejects disconnected required graph paths", () => {
  assertInvalidGraphPathSubcase({
    subcase: {
      ...GRAPH_PATH_SUBCASES[0],
      graphSteps: [{
        transitionId: "sell-to-complete",
        event: {
          type: "BUY_FILLED",
        },
      }],
    },
    expectedError: /not available from current node/,
  })
})

test("defineScenario rejects graph path event types that do not match transitions", () => {
  assertInvalidGraphPathSubcase({
    subcase: {
      ...GRAPH_PATH_SUBCASES[0],
      graphSteps: [{
        transitionId: "buy-first",
        event: {
          type: "SELL_FILLED",
        },
      }],
    },
    expectedError: /event type must match/,
  })
})

test("defineScenario rejects graph paths that do not reach a terminal node", () => {
  assertInvalidGraphPathSubcase({
    subcase: {
      id: "not-terminal",
      description: "Stop at a checkpoint",
      graphSteps: [{
        transitionId: "buy-first",
        event: {
          type: "BUY_FILLED",
        },
      }],
      then: {
        buyFilled: true,
      },
    },
    expectedError: /must end at a terminal node/,
  })
})

test("defineScenario rejects required graph paths beyond the transition bound", () => {
  const retryLoopStep = {
    transitionId: "retry-loop",
    event: {
      type: "RETRY",
    },
  }
  assertInvalidGraphPathSubcase({
    subcase: {
      ...GRAPH_PATH_SUBCASES[0],
      graphSteps: [
        {
          transitionId: "orders-to-retry",
          event: {
            type: "RECONCILE",
          },
        },
        ...Array(VALID_GRAPH.maxTransitions - 1).fill(retryLoopStep),
        {
          transitionId: "retry-complete",
          event: {
            type: "CONTINUE",
          },
        },
      ],
    },
    expectedError: /transition bound/,
  })
})

test("defineScenario requires every graph path subcase to declare its expected Then state", () => {
  assertInvalidGraphPathSubcase({
    subcase: {
      id: "missing-then",
      description: "Missing a terminal business oracle",
      graphSteps: [
        {
          transitionId: "buy-first",
          event: {
            type: "BUY_FILLED",
          },
        },
        {
          transitionId: "buy-to-complete",
          event: {
            type: "SELL_FILLED",
          },
        },
      ],
    },
    expectedError: /requires an expected Then state/,
  })
})

test("defineScenario rejects invalid graph references, reachability, bounds and terminal semantics", () => {
  assert.throws(() => defineWithGraph({
    ...VALID_GRAPH,
    startNodeId: "missing",
  }), /start node/)
  assert.throws(() => defineWithGraph(DUPLICATE_NODE_GRAPH), /duplicate node/)
  assert.throws(() => defineWithGraph(UNKNOWN_TARGET_GRAPH), /unknown target node/)
  assert.throws(() => defineWithGraph(UNREACHABLE_NODE_GRAPH), /unreachable node/)
  assert.throws(() => defineWithGraph({
    ...VALID_GRAPH,
    maxTransitions: 0,
  }), /positive bounded transition limit/)
  assert.throws(() => defineWithGraph(MISSING_TERMINAL_GRAPH), /terminal node/)
})


test("defineScenario validates and freezes multiple next-scenario branch links", () => {
  const definition = defineScenario(validScenario({
    nextScenarioId: "RS-TEST-002",
    nextScenarioIds: ["RS-TEST-003"],
  }))

  assert.equal(definition.nextScenarioId, "RS-TEST-002",
    "The existing single next-scenario link must remain backward compatible.")
  assert.deepEqual(definition.nextScenarioIds, ["RS-TEST-003"],
    "The canonical definition must preserve every additional branch target.")
  assert.equal(Object.isFrozen(definition.nextScenarioIds), true,
    "The additional branch targets must be immutable with the canonical definition.")

  assert.throws(() => defineScenario(validScenario({
    nextScenarioIds: [],
  })), /non-empty array/,
  "An explicitly supplied branch list must contain at least one target.")
  assert.throws(() => defineScenario(validScenario({
    nextScenarioIds: ["invalid target"],
  })), /invalid string/,
  "Branch targets must be valid scenario identifiers.")
  assert.throws(() => defineScenario(validScenario({
    nextScenarioId: "RS-TEST-002",
    nextScenarioIds: ["RS-TEST-002"],
  })), /must not contain duplicates/,
  "The legacy link and additional branch list must not repeat the same target.")
  assert.throws(() => defineScenario(validScenario({
    nextScenarioIds: ["RS-TEST-FACTORY-001"],
  })), /cannot link to itself/,
  "A canonical scenario must not link to itself.")
})
