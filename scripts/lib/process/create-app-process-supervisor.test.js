import assert from "node:assert/strict"
import test from "node:test"

import { createAppProcessSupervisor } from "./create-app-process-supervisor.js"

function createChildProcessStub() {
  const signals = []
  return {
    exitCode: null,
    killed: false,
    kill(signal) {
      signals.push(signal)
      this.killed = true
      return true
    },
    signals,
  }
}

test("Ctrl+C leaves foreground children alive to handle graceful shutdown themselves", () => {
  const child = createChildProcessStub()
  const children = new Map([["server", child]])
  const processRef = { exitCode: undefined }
  const supervisor = createAppProcessSupervisor({
    children,
    processRef,
  })

  supervisor.handleSignal("SIGINT")

  assert.deepEqual(
    child.signals,
    [],
    "The launcher must not send a second SIGTERM after Ctrl+C has already reached the foreground child.",
  )
  assert.equal(
    processRef.exitCode,
    130,
    "The launcher must retain the conventional Ctrl+C exit status while waiting for its child to exit.",
  )
  assert.equal(
    children.get("server"),
    child,
    "The child must remain tracked so the launcher stays alive until graceful child shutdown completes.",
  )
})

test("non-interactive SIGTERM still forwards termination to child processes", () => {
  const child = createChildProcessStub()
  const children = new Map([["server", child]])
  const processRef = { exitCode: undefined }
  const supervisor = createAppProcessSupervisor({
    children,
    processRef,
  })

  supervisor.handleSignal("SIGTERM")

  assert.deepEqual(
    child.signals,
    ["SIGTERM"],
    "A parent-only SIGTERM must still be forwarded to the child process.",
  )
  assert.equal(
    processRef.exitCode,
    143,
    "A SIGTERM-driven launcher shutdown must retain exit status 143.",
  )
})

test("child startup or runtime failure still terminates remaining sibling processes", () => {
  const serverChild = createChildProcessStub()
  const clientChild = createChildProcessStub()
  const children = new Map([
    ["server", serverChild],
    ["client", clientChild],
  ])
  const processRef = { exitCode: undefined }
  const supervisor = createAppProcessSupervisor({
    children,
    processRef,
  })

  supervisor.stopChildren(1)

  assert.deepEqual(
    serverChild.signals,
    ["SIGTERM"],
    "A failed child must trigger cleanup of the still-running server sibling.",
  )
  assert.deepEqual(
    clientChild.signals,
    ["SIGTERM"],
    "A failed child must trigger cleanup of the still-running client sibling.",
  )
  assert.equal(
    processRef.exitCode,
    1,
    "The launcher must propagate a non-zero child failure status.",
  )
})
