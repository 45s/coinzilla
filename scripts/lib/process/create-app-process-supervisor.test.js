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
  const children = new Map([
    ["server", child],
  ])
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

test("successful child shutdown preserves the Ctrl+C exit status", () => {
  const child = createChildProcessStub()
  const children = new Map([
    ["server", child],
  ])
  const processRef = { exitCode: undefined }
  const supervisor = createAppProcessSupervisor({
    children,
    processRef,
  })

  supervisor.handleSignal("SIGINT")
  children.delete("server")
  supervisor.handleChildExit({
    code: 0,
    signal: null,
  })

  assert.equal(
    processRef.exitCode,
    130,
    "A child that completes graceful shutdown successfully must not erase the launcher's Ctrl+C exit status.",
  )
  assert.deepEqual(
    child.signals,
    [],
    "The launcher must not send any termination signal while the child is completing its own graceful shutdown.",
  )
})

test("incomplete child shutdown failure overrides the Ctrl+C exit status", () => {
  const child = createChildProcessStub()
  const children = new Map([["server", child]])
  const processRef = { exitCode: undefined }
  const supervisor = createAppProcessSupervisor({
    children,
    processRef,
  })

  supervisor.handleSignal("SIGINT")
  children.delete("server")
  supervisor.handleChildExit({
    code: 1,
    signal: null,
  })

  assert.equal(
    processRef.exitCode,
    1,
    "A child that reports incomplete graceful shutdown must propagate its failure instead of hiding it behind exit code 130.",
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


test("incomplete child shutdown failure overrides the parent SIGTERM exit status", () => {
  const child = createChildProcessStub()
  const children = new Map([["server", child]])
  const processRef = { exitCode: undefined }
  const supervisor = createAppProcessSupervisor({
    children,
    processRef,
  })

  supervisor.handleSignal("SIGTERM")
  children.delete("server")
  supervisor.handleChildExit({
    code: 1,
    signal: null,
  })

  assert.equal(
    processRef.exitCode,
    1,
    "A child that reports incomplete shutdown must propagate its failure instead of hiding it behind the parent's SIGTERM status.",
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

  supervisor.handleChildExit({
    code: 1,
    signal: null,
  })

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

test("a successful build child still stops a composite app when required", () => {
  const serverChild = createChildProcessStub()
  const clientBuildChild = createChildProcessStub()
  const children = new Map([
    ["server", serverChild],
    ["client:prod", clientBuildChild],
  ])
  const processRef = { exitCode: undefined }
  const supervisor = createAppProcessSupervisor({
    children,
    processRef,
  })

  supervisor.handleChildExit({
    code: 0,
    signal: null,
    stopOnSuccessfulExit: true,
  })

  assert.deepEqual(
    serverChild.signals,
    ["SIGTERM"],
    "A successful child that is required to remain alongside the server must still stop the composite app when it exits.",
  )
  assert.deepEqual(
    clientBuildChild.signals,
    ["SIGTERM"],
    "Composite-app cleanup must preserve the existing child termination behavior.",
  )
  assert.equal(
    processRef.exitCode,
    0,
    "A successful required child exit must retain the successful composite exit status.",
  )
})


test("unexpected child signal termination overrides Ctrl+C when it differs from the requested signal", () => {
  const child = createChildProcessStub()
  const children = new Map([["server", child]])
  const processRef = { exitCode: undefined }
  const supervisor = createAppProcessSupervisor({
    children,
    processRef,
  })

  supervisor.handleSignal("SIGINT")
  children.delete("server")
  supervisor.handleChildExit({
    code: null,
    signal: "SIGTERM",
  })

  assert.equal(
    processRef.exitCode,
    143,
    "A child killed by an unexpected SIGTERM must not be reported as a successful Ctrl+C shutdown.",
  )
})


test("sibling SIGTERM during failure cleanup does not mask the original child failure", () => {
  const failedChild = createChildProcessStub()
  const siblingChild = createChildProcessStub()
  const children = new Map([
    ["server", failedChild],
    ["client", siblingChild],
  ])
  const processRef = { exitCode: undefined }
  const supervisor = createAppProcessSupervisor({
    children,
    processRef,
  })

  children.delete("server")
  supervisor.handleChildExit({
    code: 1,
    signal: null,
  })
  children.delete("client")
  supervisor.handleChildExit({
    code: null,
    signal: "SIGTERM",
  })

  assert.equal(
    processRef.exitCode,
    1,
    "A SIGTERM caused by sibling cleanup must not replace the original startup/runtime failure exit code.",
  )
})
