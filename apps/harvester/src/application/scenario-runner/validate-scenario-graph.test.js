import assert from "node:assert/strict"
import test from "node:test"
import { validateScenarioGraph, validateScenarioGraphForScenario } from "./validate-scenario-graph.js"

const VALID_GRAPH = {
  startNodeId: "orders-open",
  maxTransitions: 8,
  nodes: [
    {
      id: "orders-open",
      kind: "STATE",
      label: "Orders open",
      expectedState: {
        activeOrders: 2,
      },
      assertions: [
        {
          id: "both-orders-active",
          expected: true,
        },
      ],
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
  ],
  transitions: [
    {
      id: "buy-first",
      from: "orders-open",
      to: "buy-filled",
      eventType: "BUY_FILLED",
      guard: {
        orderState: "OPEN",
      },
    },
    {
      id: "sell-first",
      from: "orders-open",
      to: "sell-filled",
      eventType: "SELL_FILLED",
    },
    {
      id: "buy-complete",
      from: "buy-filled",
      to: "completed",
      eventType: "SELL_FILLED",
    },
    {
      id: "sell-complete",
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
      id: "orders-retry",
      from: "orders-open",
      to: "retry",
      eventType: "RECONCILE",
    },
  ],
}

function withGraph(overrides) {
  return {
    ...VALID_GRAPH,
    ...overrides,
  }
}

function createNode({ id, kind }) {
  return {
    id,
    kind,
  }
}

function createTransition({ id, from, to, eventType }) {
  return {
    id,
    from,
    to,
    eventType,
  }
}

function validate(graph = VALID_GRAPH) {
  return validateScenarioGraph({ graph })
}

function expectInvalidGraph({ graph, pattern, message }) {
  assert.throws(() => validate(graph), pattern, message)
}

function replaceNode({ nodeId, changes }) {
  return VALID_GRAPH.nodes.map((node) => node.id === nodeId
    ? {
      ...node,
      ...changes,
    }
    : node)
}

function replaceTransition({ transitionId, changes }) {
  return VALID_GRAPH.transitions.map((transition) => transition.id === transitionId
    ? {
      ...transition,
      ...changes,
    }
    : transition)
}

const CANONICAL_SCENARIO = {
  given: {
    concurrentStrategies: ["CG_coinGrabber", "RS_recoverySeller"],
  },
  then: {
    activeOrders: 2,
  },
  inputSchema: {
    properties: {
      symbol: {
        type: "string",
      },
    },
  },
  graph: {
    startNodeId: "start",
    maxTransitions: 2,
    nodes: [
      {
        id: "start",
        kind: "STATE",
      },
      {
        id: "done",
        kind: "TERMINAL",
        expectedState: {
          activeOrders: 2,
        },
        assertions: [
          {
            id: "two-orders",
            expected: true,
          },
        ],
      },
    ],
    transitions: [
      {
        id: "complete",
        from: "start",
        to: "done",
        eventType: "BUY_FILLED",
      },
    ],
  },
}

function cloneCanonicalScenarioGraph() {
  return structuredClone(CANONICAL_SCENARIO.graph)
}

test("reusable graphs may customize labels while preserving canonical business oracles", () => {
  const graph = cloneCanonicalScenarioGraph()
  graph.nodes[0].label = "User-defined starting point"

  assert.equal(validateScenarioGraphForScenario({
    graph,
    scenario: CANONICAL_SCENARIO,
  }), true)
})

test("reusable graphs cannot alter or remove canonical expected-state oracles", () => {
  const changedValue = cloneCanonicalScenarioGraph()
  changedValue.nodes[1].expectedState.activeOrders = 0
  assert.throws(() => validateScenarioGraphForScenario({
    graph: changedValue,
    scenario: CANONICAL_SCENARIO,
  }), /must match a canonical production business-state oracle/)

  const removedOracle = cloneCanonicalScenarioGraph()
  delete removedOracle.nodes[1].expectedState
  assert.throws(() => validateScenarioGraphForScenario({
    graph: removedOracle,
    scenario: CANONICAL_SCENARIO,
  }), /must preserve canonical expectedState oracle/)
})

test("reusable graphs cannot alter or remove canonical production assertions", () => {
  const changedAssertions = cloneCanonicalScenarioGraph()
  changedAssertions.nodes[1].assertions[0].expected = false
  assert.throws(() => validateScenarioGraphForScenario({
    graph: changedAssertions,
    scenario: CANONICAL_SCENARIO,
  }), /must match a canonical production assertion set/)

  const removedAssertions = cloneCanonicalScenarioGraph()
  delete removedAssertions.nodes[1].assertions
  assert.throws(() => validateScenarioGraphForScenario({
    graph: removedAssertions,
    scenario: CANONICAL_SCENARIO,
  }), /must preserve canonical assertions/)
})

test("scenario graph validation accepts branching, convergence and bounded cycles", () => {
  assert.equal(validate(), true,
    "A graph with multiple outgoing paths, converging edges and a bounded retry cycle must be valid.")
})

test("scenario graph validation rejects malformed graph envelopes", () => {
  expectInvalidGraph({
    graph: null,
    pattern: /plain object/,
    message: "A graph must be a plain declarative object.",
  })
  expectInvalidGraph({
    graph: withGraph({ unexpected: true }),
    pattern: /unsupported property/,
    message: "Unknown graph properties must fail closed.",
  })
  expectInvalidGraph({
    graph: withGraph({ startNodeId: "bad id" }),
    pattern: /startNodeId/,
    message: "The start node identifier must be stable.",
  })
  expectInvalidGraph({
    graph: withGraph({ maxTransitions: 0 }),
    pattern: /positive bounded transition limit/,
    message: "Automated traversal must have a positive bound.",
  })
  expectInvalidGraph({
    graph: withGraph({ nodes: [] }),
    pattern: /non-empty nodes array/,
    message: "A graph must declare nodes.",
  })
  expectInvalidGraph({
    graph: withGraph({ transitions: [] }),
    pattern: /non-empty transitions array/,
    message: "A graph must declare transitions.",
  })
})

test("scenario graph validation rejects invalid node identity and duplicate nodes", () => {
  expectInvalidGraph({
    graph: withGraph({ nodes: [null] }),
    pattern: /plain object/,
    message: "Every node must be a plain declarative object.",
  })
  expectInvalidGraph({
    graph: withGraph({
      nodes: [
        createNode({
          id: "bad id",
          kind: "STATE",
        }),
      ],
    }),
    pattern: /valid identifier/,
    message: "Every node must use a stable identifier.",
  })
  expectInvalidGraph({
    graph: withGraph({
      nodes: [
        createNode({
          id: "orders-open",
          kind: "INVALID",
        }),
      ],
    }),
    pattern: /invalid kind/,
    message: "Node kinds must use the supported vocabulary.",
  })
  expectInvalidGraph({
    graph: withGraph({
      nodes: [
        ...VALID_GRAPH.nodes,
        createNode({
          id: "orders-open",
          kind: "STATE",
        }),
      ],
    }),
    pattern: /duplicate node/,
    message: "Node identifiers must be unique.",
  })
  expectInvalidGraph({
    graph: withGraph({
      nodes: [
        {
          id: "orders-open",
          kind: "STATE",
          unexpected: true,
        },
      ],
    }),
    pattern: /unsupported property/,
    message: "Unknown node fields must fail closed.",
  })
})

test("scenario graph validation rejects invalid node checkpoint metadata", () => {
  expectInvalidGraph({
    graph: withGraph({
      nodes: replaceNode({
        nodeId: "orders-open",
        changes: {
          label: " ",
        },
      }),
    }),
    pattern: /label must be non-empty/,
    message: "Optional node labels must not be blank.",
  })
  expectInvalidGraph({
    graph: withGraph({
      nodes: replaceNode({
        nodeId: "orders-open",
        changes: {
          expectedState: [],
        },
      }),
    }),
    pattern: /expectedState must be a plain object/,
    message: "Expected business state must remain declarative object data.",
  })
  expectInvalidGraph({
    graph: withGraph({
      nodes: replaceNode({
        nodeId: "orders-open",
        changes: {
          assertions: [null],
        },
      }),
    }),
    pattern: /assertions must be an array of plain objects/,
    message: "Checkpoint assertions must be declarative objects.",
  })
})

test("scenario graph validation rejects malformed transition identity and references", () => {
  expectInvalidGraph({
    graph: withGraph({ transitions: [null] }),
    pattern: /plain object/,
    message: "Every transition must be a plain declarative object.",
  })
  expectInvalidGraph({
    graph: withGraph({
      transitions: [
        createTransition({
          id: "bad id",
          from: "orders-open",
          to: "completed",
          eventType: "DONE",
        }),
      ],
    }),
    pattern: /valid identifier/,
    message: "Every transition must use a stable identifier.",
  })
  expectInvalidGraph({
    graph: withGraph({
      transitions: [
        ...VALID_GRAPH.transitions,
        { ...VALID_GRAPH.transitions[0] },
      ],
    }),
    pattern: /duplicate transition/,
    message: "Transition identifiers must be unique.",
  })
  expectInvalidGraph({
    graph: withGraph({
      transitions: [
        createTransition({
          id: "unknown-source",
          from: "missing",
          to: "completed",
          eventType: "DONE",
        }),
      ],
    }),
    pattern: /unknown source node/,
    message: "A transition must reference an existing source node.",
  })
  expectInvalidGraph({
    graph: withGraph({
      transitions: [
        createTransition({
          id: "unknown-target",
          from: "orders-open",
          to: "missing",
          eventType: "DONE",
        }),
      ],
    }),
    pattern: /unknown target node/,
    message: "A transition must reference an existing target node.",
  })
})

test("scenario graph validation rejects invalid transition events, guards and fields", () => {
  expectInvalidGraph({
    graph: withGraph({
      transitions: [
        createTransition({
          id: "missing-event",
          from: "orders-open",
          to: "completed",
          eventType: " ",
        }),
      ],
    }),
    pattern: /requires an eventType/,
    message: "Every transition must identify its external event type.",
  })
  expectInvalidGraph({
    graph: withGraph({
      transitions: replaceTransition({
        transitionId: "buy-first",
        changes: {
          guard: [],
        },
      }),
    }),
    pattern: /guard must be a plain declarative object/,
    message: "Transition guards must be declarative data.",
  })
  expectInvalidGraph({
    graph: withGraph({
      transitions: [
        {
          id: "buy-first",
          from: "orders-open",
          to: "buy-filled",
          eventType: "BUY_FILLED",
          unexpected: true,
        },
      ],
    }),
    pattern: /unsupported property/,
    message: "Unknown transition fields must fail closed.",
  })
})

test("scenario graph validation requires explicit terminal nodes and terminal boundaries", () => {
  expectInvalidGraph({
    graph: withGraph({
      nodes: replaceNode({
        nodeId: "completed",
        changes: {
          kind: "STATE",
        },
      }),
    }),
    pattern: /terminal node/,
    message: "Every graph must declare an explicit terminal node.",
  })
  expectInvalidGraph({
    graph: withGraph({
      transitions: [
        ...VALID_GRAPH.transitions,
        {
          id: "terminal-outgoing",
          from: "completed",
          to: "orders-open",
          eventType: "RESTART",
        },
      ],
    }),
    pattern: /terminal node .* cannot have outgoing/,
    message: "Terminal nodes cannot have outgoing transitions.",
  })
})

test("scenario graph validation requires reachable nodes and terminal paths", () => {
  expectInvalidGraph({
    graph: withGraph({
      nodes: [
        ...VALID_GRAPH.nodes,
        createNode({
          id: "unreachable",
          kind: "STATE",
        }),
      ],
    }),
    pattern: /unreachable node/,
    message: "Every declared node must be reachable from the graph start.",
  })
  expectInvalidGraph({
    graph: withGraph({
      nodes: [
        ...VALID_GRAPH.nodes,
        createNode({
          id: "dead-end",
          kind: "STATE",
        }),
      ],
      transitions: [
        ...VALID_GRAPH.transitions,
        createTransition({
          id: "dead-end-path",
          from: "orders-open",
          to: "dead-end",
          eventType: "DEAD_END",
        }),
      ],
    }),
    pattern: /cannot reach a terminal node/,
    message: "Every reachable business path must reach a terminal state.",
  })
  expectInvalidGraph({
    graph: withGraph({
      startNodeId: "missing",
    }),
    pattern: /start node .* does not exist/,
    message: "The graph start must resolve to an actual node.",
  })
})
