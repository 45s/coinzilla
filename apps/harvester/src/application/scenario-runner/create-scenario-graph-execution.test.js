import assert from "node:assert/strict"
import test from "node:test"
import { createScenarioGraphExecution } from "./create-scenario-graph-execution.js"

const GRAPH = {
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
      id: "sell-filled",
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
      guard: {
        allowBuy: true,
      },
    },
    {
      id: "sell-first",
      from: "orders-open",
      to: "sell-filled",
      eventType: "SELL_FILLED",
      guard: {
        allowSell: true,
      },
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
  ],
}

function createExecution(overrides = {}) {
  return createScenarioGraphExecution({
    graph: GRAPH,
    runId: "graph-run",
    context: {
      branchId: "main",
    },
    applyEvent: async ({ event }) => ({
      accepted: true,
      eventType: event.type,
    }),
    captureEvidence: async ({ result }) => ({
      decision: result.eventType,
      passed: result.accepted,
    }),
    evaluateGuard: async () => true,
    ...overrides,
  })
}

function createEvent({ type, sequence = 1 }) {
  return {
    type,
    sequence,
  }
}

test("graph execution starts at the declared node and exposes guarded outgoing transitions", async () => {
  const execution = createExecution()
  const snapshot = execution.getSnapshot()
  const transitions = await execution.getAvailableTransitions()

  assert.equal(snapshot.status, "READY")
  assert.equal(snapshot.currentNodeId, "orders-open")
  assert.deepEqual(snapshot.path, ["orders-open"])
  assert.equal(snapshot.transitionsTaken, 0)
  assert.deepEqual(transitions.map(({ id }) => id), ["buy-first", "sell-first"])
})

test("manual graph stepping injects the selected external event and captures production evidence", async () => {
  const calls = []
  const execution = createExecution({
    applyEvent: async ({ event, transition, context }) => {
      calls.push({
        event,
        transitionId: transition.id,
        branchId: context.branchId,
      })
      return {
        accepted: true,
        productionDecision: "BUY_ACCEPTED",
      }
    },
    captureEvidence: async ({ result, fromNodeId, toNodeId }) => ({
      decision: result.productionDecision,
      fromNodeId,
      toNodeId,
      independentlyVerified: true,
    }),
  })
  const snapshot = await execution.step({
    transitionId: "buy-first",
    event: createEvent({ type: "BUY_FILLED" }),
  })

  assert.equal(calls.length, 1)
  assert.equal(calls[0].transitionId, "buy-first")
  assert.equal(calls[0].branchId, "main")
  assert.equal(snapshot.currentNodeId, "buy-filled")
  assert.equal(snapshot.status, "PAUSED")
  assert.deepEqual(snapshot.path, ["orders-open", "buy-filled"])
  assert.equal(snapshot.history[0].evidence.independentlyVerified, true)
  assert.equal(snapshot.history[0].result.productionDecision, "BUY_ACCEPTED")
})

test("graph execution preserves the supplied production context reference", async () => {
  const productionContext = {
    branchId: "production-branch",
    mutableState: {
      eventCount: 0,
    },
    adapter: () => "production-adapter",
  }
  let eventContext
  let evidenceContext
  const execution = createExecution({
    context: productionContext,
    applyEvent: async ({ context }) => {
      eventContext = context
      context.mutableState.eventCount += 1
      return {
        accepted: true,
      }
    },
    captureEvidence: async ({ context }) => {
      evidenceContext = context
      return {
        eventCount: context.mutableState.eventCount,
      }
    },
  })
  const snapshot = await execution.step({
    transitionId: "buy-first",
    event: createEvent({ type: "BUY_FILLED" }),
  })

  assert.equal(eventContext, productionContext,
    "The production event port must receive the exact supplied runtime context reference.")
  assert.equal(evidenceContext, productionContext,
    "The production evidence port must receive the same runtime context reference.")
  assert.equal(productionContext.mutableState.eventCount, 1,
    "Mutations performed by production ports must affect the branch-owned runtime context.")
  assert.equal(Object.isFrozen(productionContext), false,
    "The graph controller must not freeze a live production context containing adapters and closures.")
  assert.equal(snapshot.history[0].evidence.eventCount, 1,
    "Evidence must observe the mutation made through the original production context.")
})

test("manual graph stepping rejects invalid transitions and mismatched event types without side effects", async () => {
  let calls = 0
  const execution = createExecution({
    applyEvent: async () => {
      calls += 1
      return {
        accepted: true,
      }
    },
  })
  await assert.rejects(
    () => execution.step({
      transitionId: "buy-to-complete",
      event: createEvent({ type: "BUY_FILLED" }),
    }),
    /not available from current node/,
  )
  await assert.rejects(
    () => execution.step({
      transitionId: "buy-first",
      event: createEvent({ type: "SELL_FILLED" }),
    }),
    /does not match transition event type/,
  )
  assert.equal(calls, 0)
  assert.equal(execution.getSnapshot().currentNodeId, "orders-open")
  assert.equal(execution.getSnapshot().history.length, 0)
})

test("guarded graph transitions fail closed and only expose satisfied branches", async () => {
  const execution = createExecution({
    evaluateGuard: async ({ transition }) => transition.id === "sell-first",
  })
  const transitions = await execution.getAvailableTransitions()

  assert.deepEqual(transitions.map(({ id }) => id), ["sell-first"])
  await assert.rejects(
    () => execution.step({
      transitionId: "buy-first",
      event: createEvent({ type: "BUY_FILLED" }),
    }),
    /guard is not satisfied/,
  )
  const noEvaluator = createExecution({
    evaluateGuard: undefined,
  })
  await assert.rejects(
    () => noEvaluator.getAvailableTransitions(),
    /guard evaluator is required/,
  )
})

test("graph execution completes only after entering an explicit terminal node", async () => {
  const execution = createExecution()
  await execution.step({
    transitionId: "buy-first",
    event: createEvent({ type: "BUY_FILLED" }),
  })
  const snapshot = await execution.step({
    transitionId: "buy-to-complete",
    event: createEvent({
        type: "SELL_FILLED",
        sequence: 2,
      }),
  })

  assert.equal(snapshot.currentNodeId, "completed")
  assert.equal(snapshot.status, "COMPLETED")
  assert.deepEqual(snapshot.path, ["orders-open", "buy-filled", "completed"])
  assert.deepEqual(await execution.getAvailableTransitions(), [])
  await assert.rejects(
    () => execution.step({
      transitionId: "buy-to-complete",
      event: createEvent({
      type: "SELL_FILLED",
      sequence: 3,
    }),
    }),
    /cannot advance a terminal or failed execution/,
  )
})

test("automatic graph execution selects valid transitions and records replay input", async () => {
  const execution = createExecution()
  const snapshot = await execution.runAutomatically({
    selectTransition: async ({ availableTransitions }) => availableTransitions[0].id,
    createEvent: async ({ transition, snapshot: current }) => createEvent({
      type: transition.eventType,
      sequence: current.transitionsTaken + 1,
    }),
  })

  assert.equal(snapshot.status, "COMPLETED")
  assert.deepEqual(snapshot.path, ["orders-open", "buy-filled", "completed"])
  assert.deepEqual(execution.getReplaySequence(), [
    {
      transitionId: "buy-first",
      event: createEvent({ type: "BUY_FILLED" }),
    },
    {
      transitionId: "buy-to-complete",
      event: createEvent({
      type: "SELL_FILLED",
      sequence: 2,
    }),
    },
  ])
})

test("automatic graph execution reports blocked paths and enforces the traversal bound", async () => {
  const blocked = createExecution({
    evaluateGuard: async () => false,
  })
  const blockedSnapshot = await blocked.runAutomatically({
    selectTransition: async () => "unused",
    createEvent: async () => createEvent({ type: "BUY_FILLED" }),
  })
  assert.equal(blockedSnapshot.status, "BLOCKED")

  const boundedGraph = {
    ...GRAPH,
    maxTransitions: 1,
    nodes: [
      GRAPH.nodes[0],
      GRAPH.nodes[1],
      GRAPH.nodes[3],
    ],
    transitions: [
      GRAPH.transitions[0],
      {
        id: "buy-loop",
        from: "buy-filled",
        to: "buy-filled",
        eventType: "RETRY",
      },
      {
        id: "buy-terminal",
        from: "buy-filled",
        to: "completed",
        eventType: "DONE",
      },
    ],
  }
  const bounded = createExecution({
    graph: boundedGraph,
  })
  const boundedSnapshot = await bounded.step({
    transitionId: "buy-first",
    event: createEvent({ type: "BUY_FILLED" }),
  })
  assert.equal(boundedSnapshot.status, "LIMIT_REACHED")
  assert.equal(boundedSnapshot.transitionsTaken, 1)
})

test("failed production event application fails the graph without advancing its node", async () => {
  const execution = createExecution({
    applyEvent: async () => {
      throw new Error("production event handler failed")
    },
  })
  await assert.rejects(
    () => execution.step({
      transitionId: "buy-first",
      event: createEvent({ type: "BUY_FILLED" }),
    }),
    /production event handler failed/,
  )
  const snapshot = execution.getSnapshot()
  assert.equal(snapshot.status, "FAILED")
  assert.equal(snapshot.currentNodeId, "orders-open")
  assert.match(snapshot.diagnostics[0].message, /production event handler failed/)
})

test("independent graph executions isolate their paths, histories and run contexts", async () => {
  const first = createExecution({
    runId: "branch-a",
    context: {
      branchId: "A",
    },
  })
  const second = createExecution({
    runId: "branch-b",
    context: {
      branchId: "B",
    },
  })
  await first.step({
    transitionId: "buy-first",
    event: createEvent({ type: "BUY_FILLED" }),
  })

  assert.equal(first.getSnapshot().history.length, 1)
  assert.equal(second.getSnapshot().history.length, 0)
  assert.equal(first.getSnapshot().runId, "branch-a")
  assert.equal(second.getSnapshot().runId, "branch-b")
  assert.deepEqual(second.getSnapshot().path, ["orders-open"])
})


test("concurrent manual graph steps cannot apply two events to the same checkpoint", async () => {
  let releaseApplyEvent
  let signalApplyEventStarted
  let applyEventCalls = 0
  const applyEventGate = new Promise((resolve) => {
    releaseApplyEvent = resolve
  })
  const applyEventStarted = new Promise((resolve) => {
    signalApplyEventStarted = resolve
  })
  const execution = createExecution({
    applyEvent: async ({ event }) => {
      applyEventCalls += 1
      signalApplyEventStarted()
      await applyEventGate
      return {
        accepted: true,
        eventType: event.type,
      }
    },
  })

  const firstStep = execution.step({
    transitionId: "buy-first",
    event: createEvent({ type: "BUY_FILLED" }),
  })
  await applyEventStarted
  assert.equal(applyEventCalls, 1,
    "The first event must enter its production handler before the competing step is attempted.")
  await assert.rejects(
    () => execution.step({
      transitionId: "sell-first",
      event: createEvent({ type: "SELL_FILLED" }),
    }),
    /already has a step in progress/,
  )
  releaseApplyEvent()
  const completed = await firstStep

  assert.equal(applyEventCalls, 1)
  assert.equal(completed.currentNodeId, "buy-filled")
  assert.equal(completed.history.length, 1)
  assert.equal(applyEventCalls, 1)
})
