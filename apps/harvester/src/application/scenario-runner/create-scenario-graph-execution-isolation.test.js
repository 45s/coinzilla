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

test("graph execution preserves the identity of its branch-owned production context", async () => {
  const runContext = {
    portfolio: {
      quoteBalance: "100.00",
    },
    readBalance: () => "100.00",
  }
  let observedContext
  const execution = createExecution({
    context: runContext,
    applyEvent: async ({ context }) => {
      observedContext = context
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

  assert.equal(observedContext, runContext,
    "Graph execution must preserve the production context reference because it may contain non-serializable ports and closures.")
})

test("independent graph branches can mutate their own production contexts without cross-branch contamination", async () => {
  const firstContext = {
    portfolio: {
      quoteBalance: "100.00",
    },
  }
  const secondContext = {
    portfolio: {
      quoteBalance: "100.00",
    },
  }
  const firstExecution = createExecution({
    context: firstContext,
    applyEvent: async ({ context }) => {
      context.portfolio.quoteBalance = "50.00"
      return {
        accepted: true,
      }
    },
  })
  const secondExecution = createExecution({
    context: secondContext,
    applyEvent: async ({ context }) => {
      context.portfolio.quoteBalance = "75.00"
      return {
        accepted: true,
      }
    },
  })

  await firstExecution.step({
    transitionId: "finish",
    event: {
      type: "FINISH",
    },
  })
  assert.equal(firstContext.portfolio.quoteBalance, "50.00",
    "A branch's production event must be allowed to mutate its own run-local portfolio state.")
  assert.equal(secondContext.portfolio.quoteBalance, "100.00",
    "A separate branch must retain its own initial portfolio state after the first branch advances.")

  await secondExecution.step({
    transitionId: "finish",
    event: {
      type: "FINISH",
    },
  })
  assert.equal(secondContext.portfolio.quoteBalance, "75.00",
    "The second branch must advance using only its own production context.")
  assert.equal(firstContext.portfolio.quoteBalance, "50.00",
    "Advancing the second branch must not mutate the first branch's completed state.")
})
