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

function validate(graph = VALID_GRAPH) {
  return validateScenarioGraph({ graph })
}

test("scenario graph validation accepts branching, convergence and bounded cycles", () => {
  assert.equal(validate(), true,
    "A directed graph with multiple outgoing paths, converging edges and a bounded retry cycle must be valid.")
})

test("scenario graph validation rejects malformed graph envelopes and unbounded traversal", () => {
  assert.throws(() => validate(null), /plain object/,
    "A graph must be a plain declarative object.")
  assert.throws(() => validate({ ...VALID_GRAPH, unexpected: true }), /unsupported property/,
    "Unknown graph properties must fail closed instead of being silently ignored.")
  assert.throws(() => validate({ ...VALID_GRAPH, startNodeId: "bad id" }), /startNodeId/,
    "The start node identifier must follow the stable graph identifier contract.")
  assert.throws(() => validate({ ...VALID_GRAPH, maxTransitions: 0 }), /positive bounded transition limit/,
    "Automated graph traversal must have a positive transition bound.")
  assert.throws(() => validate({ ...VALID_GRAPH, nodes: [] }), /non-empty nodes array/,
    "A graph must declare at least one node.")
  assert.throws(() => validate({ ...VALID_GRAPH, transitions: [] }), /non-empty transitions array/,
    "A graph must declare at least one transition.")
})

test("scenario graph validation rejects invalid and duplicate nodes", () => {
  assert.throws(() => validate({ ...VALID_GRAPH, nodes: [null] }), /plain object/,
    "Every graph node must be a plain declarative object.")
  assert.throws(() => validate({
    ...VALID_GRAPH,
    nodes: [{ id: "bad id", kind: "STATE" }],
  }), /valid identifier/,
  "Every graph node must use a stable identifier.")
  assert.throws(() => validate({
    ...VALID_GRAPH,
    nodes: [{ id: "orders-open", kind: "INVALID" }],
  }), /invalid kind/,
  "Graph node kinds must come from the supported state/checkpoint/event/terminal vocabulary.")
  assert.throws(() => validate({
    ...VALID_GRAPH,
    nodes: [
      ...VALID_GRAPH.nodes,
      { id: "orders-open", kind: "STATE" },
    ],
  }), /duplicate node/,
  "Graph node identifiers must be unique.")
  assert.throws(() => validate({
    ...VALID_GRAPH,
    nodes: VALID_GRAPH.nodes.map((node) => node.id === "orders-open"
      ? { ...node, label: " " }
      : node),
  }), /label must be non-empty/,
  "Optional node labels must not be blank.")
  assert.throws(() => validate({
    ...VALID_GRAPH,
    nodes: VALID_GRAPH.nodes.map((node) => node.id === "orders-open"
      ? { ...node, expectedState: [] }
      : node),
  }), /expectedState must be a plain object/,
  "Checkpoint expected state must remain declarative object data.")
  assert.throws(() => validate({
    ...VALID_GRAPH,
    nodes: VALID_GRAPH.nodes.map((node) => node.id === "orders-open"
      ? { ...node, assertions: [null] }
      : node),
  }), /assertions must be an array of plain objects/,
  "Checkpoint assertions must be represented as declarative objects.")
})

test("scenario graph validation rejects malformed transitions and unresolved references", () => {
  assert.throws(() => validate({
    ...VALID_GRAPH,
    transitions: [null],
  }), /plain object/,
  "Every graph transition must be a plain declarative object.")
  assert.throws(() => validate({
    ...VALID_GRAPH,
    transitions: [{
      id: "bad id",
      from: "orders-open",
      to: "completed",
      eventType: "DONE",
    }],
  }), /valid identifier/,
  "Every transition must use a stable identifier.")
  assert.throws(() => validate({
    ...VALID_GRAPH,
    transitions: [
      ...VALID_GRAPH.transitions,
      { ...VALID_GRAPH.transitions[0] },
    ],
  }), /duplicate transition/,
  "Transition identifiers must be unique.")
  assert.throws(() => validate({
    ...VALID_GRAPH,
    transitions: [{
      id: "unknown-source",
      from: "missing",
      to: "completed",
      eventType: "DONE",
    }],
  }), /unknown source node/,
  "A transition must reference an existing source node.")
  assert.throws(() => validate({
    ...VALID_GRAPH,
    transitions: [{
      id: "unknown-target",
      from: "orders-open",
      to: "missing",
      eventType: "DONE",
    }],
  }), /unknown target node/,
  "A transition must reference an existing target node.")
  assert.throws(() => validate({
    ...VALID_GRAPH,
    transitions: [{
      id: "missing-event",
      from: "orders-open",
      to: "completed",
      eventType: " ",
    }],
  }), /requires an eventType/,
  "A transition must identify the external event that advances the business graph.")
  assert.throws(() => validate({
    ...VALID_GRAPH,
    transitions: VALID_GRAPH.transitions.map((transition) => transition.id === "buy-first"
      ? { ...transition, guard: [] }
      : transition),
  }), /guard must be a plain declarative object/,
  "Transition guards must be data, never executable callbacks or arrays.")
})

test("scenario graph validation requires reachable nodes and explicit terminal paths", () => {
  assert.throws(() => validate({
    ...VALID_GRAPH,
    nodes: VALID_GRAPH.nodes.map((node) => node.id === "completed"
      ? { ...node, kind: "STATE" }
      : node),
  }), /terminal node/,
  "Every graph must declare at least one explicit terminal node.")
  assert.throws(() => validate({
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
  }), /terminal node .* cannot have outgoing/,
  "Terminal nodes must not allow traversal to continue after completion.")
  assert.throws(() => validate({
    ...VALID_GRAPH,
    nodes: [
      ...VALID_GRAPH.nodes,
      { id: "unreachable", kind: "STATE" },
    ],
  }), /unreachable node/,
  "Every declared node must be reachable from the graph start.")
  assert.throws(() => validate({
    ...VALID_GRAPH,
    nodes: [
      ...VALID_GRAPH.nodes,
      { id: "dead-end", kind: "STATE" },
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
  }), /cannot reach a terminal node/,
  "Every reachable business path must retain a route to an explicit terminal state.")
  assert.throws(() => validate({
    ...VALID_GRAPH,
    startNodeId: "missing",
  }), /start node .* does not exist/,
  "The declared graph start must resolve to an actual node.")
})
