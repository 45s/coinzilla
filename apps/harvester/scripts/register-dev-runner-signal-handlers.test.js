import assert from "node:assert/strict"
import { EventEmitter } from "node:events"
import test from "node:test"
import { registerDevRunnerSignalHandlers } from "./register-dev-runner-signal-handlers.js"

test("forwards repeated shutdown signals until the child has closed", () => {
  const processRef = new EventEmitter()
  const receivedSignals = []
  const unregister = registerDevRunnerSignalHandlers({
    processRef,
    handleSignal: (signal) => receivedSignals.push(signal),
  })

  processRef.emit("SIGINT")
  processRef.emit("SIGINT")
  processRef.emit("SIGTERM")

  assert.deepEqual(
    receivedSignals,
    ["SIGINT", "SIGINT", "SIGTERM"],
    "Every signal must reach the child so an incomplete shutdown can be retried after the prior attempt settles.",
  )

  unregister()
  processRef.emit("SIGINT")
  assert.deepEqual(
    receivedSignals,
    ["SIGINT", "SIGINT", "SIGTERM"],
    "Signal listeners must be removed when the child closes.",
  )
})

test("signal listener cleanup is idempotent", () => {
  const processRef = new EventEmitter()
  const receivedSignals = []
  const unregister = registerDevRunnerSignalHandlers({
    processRef,
    handleSignal: (signal) => receivedSignals.push(signal),
  })

  unregister()
  unregister()
  processRef.emit("SIGTERM")

  assert.deepEqual(receivedSignals, [], "Unregistered signal handlers must not run after child closure.")
})
