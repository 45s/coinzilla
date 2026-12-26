import assert from "node:assert/strict"
import test from "node:test"
import { createScenarioGraphExecutionPayload } from "./create-scenario-graph-execution-payload.js"

const scenario = {
  id: "RS-GRAPH-PATH-001",
  graph: {
    startNodeId: "orders-open",
    maxTransitions: 2,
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
        id: "both-filled",
        kind: "TERMINAL",
      },
    ],
    transitions: [
      {
        id: "buy-fill",
        from: "orders-open",
        to: "buy-filled",
        eventType: "BUY_FILL",
      },
      {
        id: "sell-fill",
        from: "buy-filled",
        to: "both-filled",
        eventType: "SELL_FILL",
      },
    ],
  },
  when: [{
    type: "LEGACY_EVENT",
  }],
}

test("builds an isolated HSR graph execution from an explicit required transition path", () => {
  const steps = [
    {
      transitionId: "buy-fill",
      event: {
        type: "BUY_FILL",
        quantity: "2",
      },
    },
    {
      transitionId: "sell-fill",
      event: {
        type: "SELL_FILL",
        quantity: "2",
      },
    },
  ]

  assert.deepEqual(createScenarioGraphExecutionPayload({
    scenario,
    steps,
  }), {
    mode: "graph",
    graph: scenario.graph,
    replaySequence: [steps[0]],
    nextStep: steps[1],
  })
})

test("rejects a required path whose transition is not connected to the current node", () => {
  assert.throws(() => createScenarioGraphExecutionPayload({
    scenario,
    steps: [{
      transitionId: "sell-fill",
      event: {
        type: "SELL_FILL",
        quantity: "2",
      },
    }],
  }), /not available from current node/)
})

test("rejects a required path whose external event does not match its transition", () => {
  assert.throws(() => createScenarioGraphExecutionPayload({
    scenario,
    steps: [{
      transitionId: "buy-fill",
      event: {
        type: "SELL_FILL",
        quantity: "2",
      },
    }],
  }), /event type must be BUY_FILL/)
})
