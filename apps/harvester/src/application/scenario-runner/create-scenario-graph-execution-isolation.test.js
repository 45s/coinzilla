import assert from "node:assert/strict"
import test from "node:test"
import { createScenarioGraphExecution } from "./create-scenario-graph-execution.js"

const GRAPH = {
  startNodeId: "start",
  maxTransitions: 1,
  nodes: [
    {
      id: "start",
      kind: "STATE",
    },
    {
      id: "done",
      kind: "TERMINAL",
    },
  ],
  transitions: [
    {
      id: "finish",
      from: "start",
      to: "done",
      eventType: "FINISH",
    },
  ],
}

function createExecution({ context, applyEvent }) {
  return createScenarioGraphExecution({
    graph: GRAPH,
    runId: "isolated-context-run",
    context,
    applyEvent,
    captureEvidence: async () => ({
      captured: true,
    }),
  })
}

test("graph execution owns an immutable copy of caller-provided run context", async () => {
  const callerContext = {
    portfolio: {
      quoteBalance: "100.00",
    },
  }
  let observedContext
  const execution = createExecution({
    context: callerContext,
    applyEvent: async ({ context }) => {
      observedContext = context
      return {
        accepted: true,
      }
    },
  })

  callerContext.portfolio.quoteBalance = "999.00"
  await execution.step({
    transitionId: "finish",
    event: {
      type: "FINISH",
    },
  })

  assert.notEqual(observedContext, callerContext,
    "A graph run must not retain the caller's mutable context object.")
  assert.equal(observedContext.portfolio.quoteBalance, "100.00",
    "Changes made by the caller after run creation must not alter the run's initial context.")
  assert.equal(Object.isFrozen(observedContext), true,
    "The run context envelope must be immutable while production events execute.")
  assert.equal(Object.isFrozen(observedContext.portfolio), true,
    "Nested business input in a run context must also be immutable.")
})

test("graph event handlers cannot mutate the caller's initial run context", async () => {
  const callerContext = {
    portfolio: {
      quoteBalance: "100.00",
    },
  }
  const execution = createExecution({
    context: callerContext,
    applyEvent: async ({ context }) => {
      assert.equal(Object.isFrozen(context.portfolio), true,
        "Production event handlers must receive immutable run metadata, not mutable caller-owned state.")
      return {
        accepted: true,
      }
    },
  })

  await execution.step({
    transitionId: "finish",
    event: {
      type: "FINISH",
    },
  })

  assert.equal(callerContext.portfolio.quoteBalance, "100.00",
    "Executing a graph step must not mutate the caller's original initial context.")
})
