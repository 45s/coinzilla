import assert from "node:assert/strict"
import test from "node:test"
import { validateScenarioGraph } from "./validate-scenario-graph.js"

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
    message: "Unknown graph properties must fail closed instead of being silently ignored.",
  })
  expectInvalidGraph({
    graph: withGraph({ startNodeId: "bad id" }),
    pattern: /startNodeId/,
    message: "The start node identifier must follow the stable graph identifier contract.",
  })
  expectInvalidGraph({
    graph: withGraph({ maxTransitions: 0 }),
    pattern: /positive bounded transition limit/,
    message: "Automated graph traversal must have a positive transition bound.",
  })
  expectInvalidGraph({
    graph: withGraph({ nodes: [] }),
    pattern: /non-empty nodes array/,
    message: "A graph must declare at least one node.",
  })
  expectInvalidGraph({
    graph: withGraph({ transitions: [] }),
    pattern: /non-empty transitions array/,
    message: "A graph must declare at least one transition.",
  })
})

test("scenario graph validation rejects invalid and duplicate nodes", () => {
  expectInvalidGraph({
    graph: withGraph({ nodes: [null] }),
    pattern: /plain object/,
    message: "Every graph node must be a plain declarative object.",
  })
  expectInvalidGraph({
    graph: {
      ...VALID_GRAPH,
      nodes: [createNode({
        id: "bad id",
        kind: "STATE",
      })],
    },
    pattern: /valid identifier/,
    message: "Every graph node must use a stable identifier.",
  })
  expectInvalidGraph({
    graph: {
      ...VALID_GRAPH,
      nodes: [createNode({
        id: "orders-open",
        kind: "INVALID",
      })],
    },
    pattern: /invalid kind/,
    message: "Graph node kinds must use the supported state/checkpoint/event/terminal vocabulary.",
  })
  expectInvalidGraph({
    graph: {
      ...VALID_GRAPH,
      nodes: [
        {
          id: "orders-open",
          kind: "STATE",
          unexpected: true,
        },
      ],
    },
    pattern: /unsupported property/,
    message: "Graph nodes must reject unknown fields rather than silently ignoring them.",
  })
  expectInvalidGraph({
    graph: {
      ...VALID_GRAPH,
      nodes: [
        ...VALID_GRAPH.nodes,
        createNode("orders-open", "STATE"),
      ],
    },
    pattern: /duplicate node/,
    message: "Graph node identifiers must be unique.",
  })
  expectInvalidGraph({
    graph: {
      ...VALID_GRAPH,
      nodes: replaceNode({
        nodeId: "orders-open",
        changes: { label: " " },
      }),
    },
    pattern: /label must be non-empty/,
    message: "Optional node labels must not be blank.",
  })
  expectInvalidGraph({
    graph: {
      ...VALID_GRAPH,
      nodes: replaceNode({
        nodeId: "orders-open",
        changes: { expectedState: [] },
      }),
    },
    pattern: /expectedState must be a plain object/,
    message: "Checkpoint expected state must remain declarative object data.",
  })
  expectInvalidGraph({
    graph: {
      ...VALID_GRAPH,
      nodes: replaceNode({
        nodeId: "orders-open",
        changes: { assertions: [null] },
      }),
    },
    pattern: /assertions must be an array of plain objects/,
    message: "Checkpoint assertions must be represented as declarative objects.",
  })
})

test("scenario graph validation rejects malformed transitions and unresolved references", () => {
  expectInvalidGraph({
    graph: withGraph({ transitions: [null] }),
    pattern: /plain object/,
    message: "Every graph transition must be a plain declarative object.",
  })
  expectInvalidGraph({
    graph: {
      ...VALID_GRAPH,
      transitions: [
        {
          id: "buy-first",
          from: "orders-open",
          to: "buy-filled",
          eventType: "BUY_FILLED",
          unexpected: true,
        },
      ],
    },
    pattern: /unsupported property/,
    message: "Graph transitions must reject unknown fields rather than silently ignoring them.",
  })
  expectInvalidGraph({
    graph: {
      ...VALID_GRAPH,
      transitions: [createTransition({
        id: "bad id",
        from: "orders-open",
        to: "completed",
        eventType: "DONE",
      })],
    },
    pattern: /valid identifier/,
    message: "Every transition must use a stable identifier.",
  })
  expectInvalidGraph({
    graph: {
      ...VALID_GRAPH,
      transitions: [
        ...VALID_GRAPH.transitions,
        { ...VALID_GRAPH.transitions[0] },
      ],
    },
    pattern: /duplicate transition/,
    message: "Transition identifiers must be unique.",
  })
  expectInvalidGraph({
    graph: {
      ...VALID_GRAPH,
      transitions: [createTransition({
        id: "unknown-source",
        from: "missing",
        to: "completed",
        eventType: "DONE",
      })],
    },
    pattern: /unknown source node/,
    message: "A transition must reference an existing source node.",
  })
  expectInvalidGraph({
    graph: {
      ...VALID_GRAPH,
      transitions: [createTransition({
        id: "unknown-target",
        from: "orders-open",
        to: "missing",
        eventType: "DONE",
      })],
    },
    pattern: /unknown target node/,
    message: "A transition must reference an existing target node.",
  })
  expectInvalidGraph({
    graph: {
      ...VALID_GRAPH,
      transitions: [createTransition({
        id: "missing-event",
        from: "orders-open",
        to: "completed",
        eventType: " ",
      })],
    },
    pattern: /requires an eventType/,
    message: "A transition must identify the external event that advances the business graph.",
  })
  expectInvalidGraph({
    graph: {
      ...VALID_GRAPH,
      transitions: replaceTransition({
        transitionId: "buy-first",
        changes: { guard: [] },
      }),
    },
    pattern: /guard must be a plain declarative object/,
    message: "Transition guards must be data, never executable callbacks or arrays.",
  })
})

test("scenario graph validation requires explicit terminal nodes and terminal boundaries", () => {
  expectInvalidGraph({
    graph: {
      ...VALID_GRAPH,
      nodes: replaceNode({
        nodeId: "completed",
        changes: { kind: "STATE" },
      }),
    },
    pattern: /terminal node/,
    message: "Every graph must declare at least one explicit terminal node.",
  })
  expectInvalidGraph({
    graph: {
      ...VALID_GRAPH,
      transitions: [
        ...VALID_GRAPH.transitions,
        {
          id: "terminal-outgoing",
          from: "completed",
          to: "orders-open",
          eventType: "RESTART",
        },
      ],
    },
    pattern: /terminal node .* cannot have outgoing/,
    message: "Terminal nodes must not allow traversal to continue after completion.",
  })
})

test("scenario graph validation requires reachable nodes and terminal paths", () => {
  expectInvalidGraph({
    graph: {
      ...VALID_GRAPH,
      nodes: [
        ...VALID_GRAPH.nodes,
        {
          id: "unreachable",
          kind: "STATE",
        },
      ],
    },
    pattern: /unreachable node/,
    message: "Every declared node must be reachable from the graph start.",
  })
  expectInvalidGraph({
    graph: {
      ...VALID_GRAPH,
      nodes: [
        ...VALID_GRAPH.nodes,
        {
          id: "dead-end",
          kind: "STATE",
        },
      ],
      transitions: [
        ...VALID_GRAPH.transitions,
        {
          id: "dead-end-path",
          from: "orders-open",
          to: "dead-end",
          eventType: "DEAD_END",
        },
      ],
    },
    pattern: /cannot reach a terminal node/,
    message: "Every reachable business path must retain a route to an explicit terminal state.",
  })
  expectInvalidGraph({
    graph: {
      ...VALID_GRAPH,
      startNodeId: "missing",
    },
    pattern: /start node .* does not exist/,
    message: "The declared graph start must resolve to an actual node.",
  })
})
