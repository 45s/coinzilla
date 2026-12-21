import assert from "node:assert/strict"
import test from "node:test"
import { EventEmitter } from "node:events"
import { startScenarioWorker } from "./scenario-worker.js"
import { createScenarioWorkerMessageHandler } from "./scenario-worker-message-handler.js"
import { createScenarioWorkerDispatcher } from "./scenario-worker-dispatch.js"

test("worker handler aborts the matching active execution on cooperative cancel", async () => {
  const messages = []
  let observedSignal
  let disconnectCount = 0
  const handleMessage = createScenarioWorkerMessageHandler({
    dispatch: ({ signal }) => {
      assert.deepEqual(messages, [{
        type: "started",
        runId: "run-worker-cancel",
      }], "The worker must announce execution start before invoking the strategy adapter.")
      return new Promise((...settlers) => {
        const [, reject] = settlers
        observedSignal = signal
        signal.addEventListener("abort", () => reject(new Error("Scenario worker was cancelled")), {
          once: true,
        })
      })
    },
    send: (message) => messages.push(message),
    disconnect: () => {
      disconnectCount += 1
    },
  })
  const execution = handleMessage({
    type: "execute",
    runId: "run-worker-cancel",
    strategyId: "RS",
    scenarioId: "RS-004-011",
    input: {},
  })
  handleMessage({
    type: "cancel",
    runId: "different-run",
  })
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(observedSignal.aborted, false)
  handleMessage({
    type: "cancel",
    runId: "run-worker-cancel",
  })
  await execution
  assert.equal(observedSignal.aborted, true)
  assert.deepEqual(messages, [
    {
      type: "started",
      runId: "run-worker-cancel",
    },
    {
      runId: "run-worker-cancel",
      ok: false,
      error: "Scenario worker was cancelled",
    },
  ], "Cancellation must preserve the start notification before its terminal worker result.")
  assert.equal(disconnectCount, 1)
})

test("worker dispatch refuses to start work when its AbortSignal is already aborted", async () => {
  const controller = new AbortController()
  controller.abort()
  const dispatch = createScenarioWorkerDispatcher({
    adapters: [{
      strategyId: "RS",
      execute: async () => ({ passed: true }),
    }],
  })
  await assert.rejects(dispatch({
    request: {
      type: "execute",
      runId: "run-worker-already-cancelled",
      strategyId: "RS",
      scenarioId: "RS-004-011",
      input: {},
    },
    signal: controller.signal,
  }), /Scenario worker was cancelled/)
})

test("worker handler preserves typed runtime failure diagnostics across IPC", async () => {
  const messages = []
  const handleMessage = createScenarioWorkerMessageHandler({
    dispatch: async () => {
      const error = new Error("NOT_ALLOWED_IN_HSR: broker mutation blocked")
      error.name = "HsrBrokerOperationBlockedError"
      error.code = "NOT_ALLOWED_IN_HSR"
      error.operation = "cancelOrder"
      throw error
    },
    send: (message) => messages.push(message),
    disconnect: () => undefined,
  })

  await handleMessage({
    type: "execute",
    runId: "run-worker-typed-failure",
    strategyId: "RS",
    scenarioId: "RS-RUNTIME-GRAPH-001",
    input: {},
  })

  assert.deepEqual(messages, [
    {
      type: "started",
      runId: "run-worker-typed-failure",
    },
    {
      runId: "run-worker-typed-failure",
      ok: false,
      error: "NOT_ALLOWED_IN_HSR: broker mutation blocked",
      errorName: "HsrBrokerOperationBlockedError",
      errorCode: "NOT_ALLOWED_IN_HSR",
      errorOperation: "cancelOrder",
    },
  ], "Runtime safety failures must retain their typed identity and attempted operation across worker IPC.")
})


test("worker flushes each IPC message before disconnecting", async () => {
  const sent = []
  const processLike = new EventEmitter()
  processLike.send = (...args) => {
    const [message, , , callback] = args
    setImmediate(() => {
      sent.push(message)
      callback()
    })
    return true
  }
  processLike.disconnect = () => {
    sent.push({ type: "disconnected" })
  }
  const handleMessage = await startScenarioWorker({
    processLike,
    installGuards: () => undefined,
    loadAdapters: async () => [{
      strategyId: "legacy-position-reducer",
      execute: async () => ({ passed: true }),
    }],
  })

  await handleMessage({
    type: "execute",
    runId: "run-worker-ipc-flush",
    strategyId: "legacy-position-reducer",
    scenarioId: "RS-RUNTIME-SELL-SUBMISSION-001",
    input: {},
  })

  assert.deepEqual(sent.map((message) => message.type), [
    "ready",
    "started",
    undefined,
    "disconnected",
  ], "The terminal worker result must be acknowledged before the IPC channel closes.")
  assert.deepEqual(sent[2], {
    runId: "run-worker-ipc-flush",
    ok: true,
    output: { passed: true },
  })
})
