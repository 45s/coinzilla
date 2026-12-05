import assert from "node:assert/strict"
import test from "node:test"
import { createScenarioGraphSessionManager } from "./create-scenario-graph-session-manager.js"

const GRAPH = {
  startNodeId: "start",
  maxTransitions: 2,
  nodes: [
    { id: "start",
       kind: "STATE" },
    { id: "observed",
       kind: "CHECKPOINT" },
    { id: "done",
       kind: "TERMINAL" },
  ],
  transitions: [
    { id: "observe",
       from: "start",
       to: "observed",
       eventType: "MARKET_TICK" },
    { id: "finish",
       from: "observed",
       to: "done",
       eventType: "ORDER_FILLED" },
  ],
}
const CATALOG = [{
  strategyId: "opaque-registration",
  scenarios: [{
    id: "canonical-graph",
    executable: true,
    inputSchema: {
      type: "object",
      properties: { symbol: { type: "string" } },
      required: ["symbol"],
      additionalProperties: false,
    },
    graph: GRAPH,
  }],
}]
const INPUT = { symbol: "BTCUSDT" }

function createStore(initial = { profiles: [],
   sessions: [] }) {
  let state = structuredClone(initial)
  return {
    read: async () => structuredClone(state),
    write: async (next) => {
      state = structuredClone(next)
    },
    snapshot: () => structuredClone(state),
  }
}

function createRunner({ output,
   initialStatus = "Completed" } = {}) {
  const run = {
    runId: "run-1",
    status: initialStatus,
    output,
    diagnostics: [],
  }
  return {
    submit: async (submission) => {
      run.submission = structuredClone(submission)
      return { runId: run.runId,
         status: "Accepted" }
    },
    waitForRun: async () => run,
    getRun: () => run,
    cancel: async () => true,
    run,
  }
}

test("creates and persists a graph session from an executable canonical scenario", async () => {
  const store = createStore()
  const manager = createScenarioGraphSessionManager({
    runner: createRunner(),
    catalog: CATALOG,
    store,
    createId: () => "session-1",
    now: () => "2026-12-05T12:00:00.000Z",
  })
  const session = await manager.createSession({
    strategyId: "opaque-registration",
    scenarioId: "canonical-graph",
    input: INPUT,
  })
  assert.equal(session.sessionId, "session-1")
  assert.equal(session.status, "READY")
  assert.equal(session.currentNodeId, "start")
  assert.equal(store.snapshot().sessions.length, 1)
})

test("graph sessions publish and enforce only transitions with satisfied guards", async () => {
  const guardedGraph = {
    startNodeId: "start",
    maxTransitions: 2,
    nodes: [
      { id: "start", kind: "STATE" },
      { id: "orders-open", kind: "CHECKPOINT" },
      { id: "done", kind: "TERMINAL" },
    ],
    transitions: [
      {
        id: "open-orders",
        from: "start",
        to: "orders-open",
        eventType: "MARKET_TICK",
        guard: {
          type: "input-equals",
          key: "rejectSide",
          value: "NONE",
        },
      },
      {
        id: "reject-buy",
        from: "start",
        to: "done",
        eventType: "MARKET_TICK",
        guard: {
          type: "input-equals",
          key: "rejectSide",
          value: "BUY",
        },
      },
      {
        id: "buy-partial",
        from: "orders-open",
        to: "done",
        eventType: "BUY_PARTIAL_FILL",
        guard: {
          type: "order-status",
          side: "BUY",
          status: "OPEN",
        },
      },
    ],
  }
  const catalog = [{
    strategyId: "guarded-registration",
    scenarios: [{
      ...CATALOG[0].scenarios[0],
      graph: guardedGraph,
      inputSchema: {
        type: "object",
        properties: {
          symbol: {
            type: "string",
          },
          rejectSide: {
            type: "string",
            enum: ["NONE", "BUY"],
          },
        },
        required: ["symbol", "rejectSide"],
        additionalProperties: false,
      },
    }],
  }]
  const runner = createRunner({
    output: {
      status: "PAUSED",
      currentNodeId: "orders-open",
      history: [{
        transitionId: "open-orders",
        event: {
          type: "MARKET_TICK",
          price: "2",
        },
      }],
      businessState: {
        buyOrderStatus: "OPEN",
      },
      diagnostics: [],
    },
  })
  const manager = createScenarioGraphSessionManager({
    runner,
    catalog,
    store: createStore(),
    createId: () => "guarded-session",
  })
  const session = await manager.createSession({
    strategyId: "guarded-registration",
    scenarioId: "canonical-graph",
    input: {
      symbol: "BTCUSDT",
      rejectSide: "NONE",
    },
  })
  assert.deepEqual(session.availableTransitionIds, ["open-orders"])
  await assert.rejects(manager.stepSession({
    sessionId: session.sessionId,
    transitionId: "reject-buy",
    event: {
      type: "MARKET_TICK",
      price: "2",
    },
  }), (error) => error.code === "SCENARIO_GRAPH_TRANSITION_GUARD_UNSATISFIED")
  const stepped = await manager.stepSession({
    sessionId: session.sessionId,
    transitionId: "open-orders",
    event: {
      type: "MARKET_TICK",
      price: "2",
    },
  })
  assert.deepEqual(stepped.availableTransitionIds, ["buy-partial"])
})

test("manual step replays the accepted prefix through the production runner and persists evidence", async () => {
  const output = {
    status: "PAUSED",
    currentNodeId: "observed",
    history: [{
      transitionId: "observe",
      event: { type: "MARKET_TICK",
         price: "2" },
    }],
    diagnostics: [],
  }
  const runner = createRunner({ output })
  const manager = createScenarioGraphSessionManager({
    runner,
    catalog: CATALOG,
    store: createStore(),
    createId: () => "session-2",
  })
  const session = await manager.createSession({
    strategyId: "opaque-registration",
    scenarioId: "canonical-graph",
    input: INPUT,
  })
  const stepped = await manager.stepSession({
    sessionId: session.sessionId,
    transitionId: "observe",
    event: { type: "MARKET_TICK",
       price: "2" },
  })
  assert.equal(runner.run.submission.execution.mode, "graph")
  assert.deepEqual(runner.run.submission.execution.replaySequence, [])
  assert.deepEqual(runner.run.submission.execution.nextStep, {
    transitionId: "observe",
    event: { type: "MARKET_TICK",
       price: "2" },
  })
  assert.equal(stepped.status, "PAUSED")
  assert.equal(stepped.currentNodeId, "observed")
  assert.equal(stepped.replaySequence.length, 1)
})

test("rejects transitions from another node and mismatched event types before runner submission", async () => {
  const runner = createRunner()
  const manager = createScenarioGraphSessionManager({
    runner,
    catalog: CATALOG,
    store: createStore(),
    createId: () => "session-3",
  })
  const session = await manager.createSession({
    strategyId: "opaque-registration",
    scenarioId: "canonical-graph",
    input: INPUT,
  })
  await assert.rejects(manager.stepSession({
    sessionId: session.sessionId,
    transitionId: "finish",
    event: { type: "ORDER_FILLED" },
  }), /not available from current node/)
  await assert.rejects(manager.stepSession({
    sessionId: session.sessionId,
    transitionId: "observe",
    event: { type: "ORDER_FILLED" },
  }), /event type must be MARKET_TICK/)
  assert.equal(runner.run.submission, undefined)
})

test("persists reusable profiles and restores graph sessions after manager recreation", async () => {
  const store = createStore()
  const first = createScenarioGraphSessionManager({
    runner: createRunner(),
    catalog: CATALOG,
    store,
    createId: () => "session-4",
  })
  const session = await first.createSession({
    strategyId: "opaque-registration",
    scenarioId: "canonical-graph",
    input: INPUT,
  })
  assert.equal(store.snapshot().sessions.length, 1)
  const profile = await first.saveProfile({
    profileId: "profile-1",
    name: "Market tick",
    strategyId: "opaque-registration",
    scenarioId: "canonical-graph",
    input: INPUT,
    replaySequence: [{
      transitionId: "observe",
      event: { type: "MARKET_TICK",
         price: "2" },
    }],
  })
  assert.equal(profile.name, "Market tick")
  assert.equal(store.snapshot().sessions.length, 1)
  const restarted = createScenarioGraphSessionManager({
    runner: createRunner(),
    catalog: CATALOG,
    store,
  })
  assert.equal((await restarted.getSession({ sessionId: session.sessionId })).currentNodeId, "start")
  assert.equal((await restarted.listProfiles())[0].profileId, "profile-1")
  await restarted.deleteProfile({ profileId: "profile-1" })
  assert.equal((await restarted.listProfiles()).length, 0)
})

test("creates a durable session from a saved profile by replaying every accepted event", async () => {
  const runner = createRunner({
    output: {
      status: "PAUSED",
      currentNodeId: "observed",
      history: [{
        transitionId: "observe",
        event: { type: "MARKET_TICK",
           price: "2" },
      }],
      diagnostics: [],
    },
  })
  const manager = createScenarioGraphSessionManager({
    runner,
    catalog: CATALOG,
    store: createStore(),
    createId: () => "session-from-profile",
  })
  await manager.saveProfile({
    profileId: "profile-replay",
    name: "Replay one market tick",
    strategyId: "opaque-registration",
    scenarioId: "canonical-graph",
    input: INPUT,
    replaySequence: [{
      transitionId: "observe",
      event: { type: "MARKET_TICK",
         price: "2" },
    }],
  })
  const session = await manager.createSessionFromProfile({ profileId: "profile-replay" })
  assert.equal(session.status, "PAUSED")
  assert.equal(session.currentNodeId, "observed")
  assert.equal(session.replaySequence.length, 1)
  assert.equal(runner.run.submission.execution.nextStep.transitionId, "observe")
})

test("marks sessions interrupted when a worker result is missing after restart and allows safe reset", async () => {
  const session = {
    sessionId: "interrupted-session",
    strategyId: "opaque-registration",
    scenarioId: "canonical-graph",
    input: INPUT,
    graph: GRAPH,
    replaySequence: [],
    currentNodeId: "start",
    status: "RUNNING",
    latestRunId: "lost-run",
    latestRunStatus: null,
    diagnostics: [],
    createdAt: "2026-12-05T12:00:00.000Z",
    updatedAt: "2026-12-05T12:00:00.000Z",
  }
  const store = createStore({ profiles: [],
     sessions: [session] })
  const runner = createRunner()
  runner.getRun = () => null
  const manager = createScenarioGraphSessionManager({
    runner,
    catalog: CATALOG,
    store,
  })
  const interrupted = await manager.getSession({ sessionId: session.sessionId })
  assert.equal(interrupted.status, "INTERRUPTED")
  const reset = await manager.resetSession({ sessionId: session.sessionId })
  assert.equal(reset.status, "READY")
  assert.equal(reset.currentNodeId, "start")
  assert.deepEqual(reset.replaySequence, [])
})

test("deletes inactive persisted sessions and refuses to delete an active worker session", async () => {
  const store = createStore()
  const runner = createRunner()
  const manager = createScenarioGraphSessionManager({
    runner,
    catalog: CATALOG,
    store,
    createId: () => "session-delete",
  })
  const session = await manager.createSession({
    strategyId: "opaque-registration",
    scenarioId: "canonical-graph",
    input: INPUT,
  })
  assert.equal(await manager.deleteSession({ sessionId: session.sessionId }), true)
  assert.equal((await manager.listSessions()).length, 0)
  await assert.rejects(manager.deleteSession({ sessionId: session.sessionId }), /does not exist/)

  const activeStore = createStore({
    profiles: [],
    sessions: [{
      ...session,
      status: "RUNNING",
      latestRunId: "active-run",
    }],
  })
  const activeRunner = createRunner()
  activeRunner.getRun = () => ({ runId: "active-run",
     status: "Running" })
  const activeManager = createScenarioGraphSessionManager({
    runner: activeRunner,
    catalog: CATALOG,
    store: activeStore,
  })
  await assert.rejects(
    activeManager.deleteSession({ sessionId: session.sessionId }),
    /Cancel the active graph run/,
  )
})

test("marks sessions stale when canonical graph definitions change and resets onto the new graph", async () => {
  const original = createStore()
  const runner = createRunner()
  const initialManager = createScenarioGraphSessionManager({
    runner,
    catalog: CATALOG,
    store: original,
    createId: () => "stale-session",
  })
  const session = await initialManager.createSession({
    strategyId: "opaque-registration",
    scenarioId: "canonical-graph",
    input: INPUT,
  })
  const changedGraph = {
    ...GRAPH,
    maxTransitions: GRAPH.maxTransitions + 1,
  }
  const changedCatalog = [{
    ...CATALOG[0],
    scenarios: [{
      ...CATALOG[0].scenarios[0],
      graph: changedGraph,
    }],
  }]
  const updatedManager = createScenarioGraphSessionManager({
    runner,
    catalog: changedCatalog,
    store: original,
  })
  const stale = await updatedManager.getSession({ sessionId: session.sessionId })
  assert.equal(stale.status, "STALE")
  await assert.rejects(
    updatedManager.stepSession({
      sessionId: session.sessionId,
      transitionId: "observe",
      event: { type: "MARKET_TICK" },
    }),
    /terminal graph session/,
  )
  const reset = await updatedManager.resetSession({ sessionId: session.sessionId })
  assert.equal(reset.status, "READY")
  assert.equal(reset.graph.maxTransitions, changedGraph.maxTransitions)
})

test("blocks session creation for unknown or non-executable scenarios and invalid input", async () => {
  const manager = createScenarioGraphSessionManager({
    runner: createRunner(),
    catalog: CATALOG,
    store: createStore(),
  })
  await assert.rejects(manager.createSession({
    strategyId: "missing",
    scenarioId: "canonical-graph",
    input: INPUT,
  }), /not registered/)
  await assert.rejects(manager.createSession({
    strategyId: "opaque-registration",
    scenarioId: "canonical-graph",
    input: { symbol: 4 },
  }), /symbol/)
})
