import assert from "node:assert/strict"
import test from "node:test"
import { EventEmitter } from "node:events"

import {
  buildScenarioSeccompFilter,
  createLinuxBubblewrapSandboxLauncher,
} from "./create-linux-bubblewrap-sandbox-launcher.js"

const SANDBOX_PROFILE = Object.freeze({
  networkAccess: "deny",
  filesystemAccess: "read-only-allowlisted-runtime",
  processExecution: "deny-child-processes",
  memoryLimitBytes: 268_435_456,
  cpuTimeLimitMs: 30_000,
  wallTimeLimitMs: 30_000,
  maxOutputBytes: 1_048_576,
})

function resolveTestExecutableOutput({ executable, args }) {
  if (args[0] === "--version" && executable === "/usr/bin/bwrap") {
    return "bubblewrap 0.8.0"
  }
  if (args[0] === "--version" && executable === "/usr/bin/prlimit") {
    return "prlimit 2.39"
  }
  if (args[0] === "--help" && executable === "/usr/bin/bwrap") {
    return "usage: bwrap --seccomp --preserve-fds"
  }
  return ""
}

function hasReadOnlyBind({ argumentsList, source, target }) {
  return argumentsList.some((argument, index) =>
    argument === "--ro-bind" &&
    argumentsList[index + 1] === source &&
    argumentsList[index + 2] === target)
}

function resolveTestExecutableOutput({ executable, args }) {
  if (args[0] === "--version" && executable === "/usr/bin/bwrap") {
    return "bubblewrap 0.8.0"
  }
  if (args[0] === "--version" && executable === "/usr/bin/prlimit") {
    return "prlimit 2.39"
  }
  if (args[0] === "--help" && executable === "/usr/bin/bwrap") {
    return "usage: bwrap --seccomp --preserve-fds"
  }
  return ""
}

function hasReadOnlyBind({ argumentsList, source, target }) {
  for (let index = 0; index < argumentsList.length - 2; index += 1) {
    if (argumentsList[index] === "--ro-bind" &&
        argumentsList[index + 1] === source &&
        argumentsList[index + 2] === target) {
      return true
    }
  }
  return false
}

function createSpawnHandler({ spawnChild, onSpawn }) {
  return (...argumentsList) => {
    onSpawn(argumentsList)
    if (spawnChild) {
      return spawnChild
    }
    throw new Error("Sandbox process must not spawn for an invalid worker path")
  }
}

function createLauncherHarness({ cleanupError = null, spawnChild = null } = {}) {
  let cleanupCount = 0
  let spawnCount = 0
  let spawnArguments = null
  const cgroupController = {
    verify() {},
    create() {
      return {
        cgroupProcsPath: "/sys/fs/cgroup/scenario-runner-test/cgroup.procs",
        cleanup() {
          cleanupCount += 1
          if (cleanupError) {
            throw cleanupError
          }
        },
      }
    },
  }
  const launcher = createLinuxBubblewrapSandboxLauncher({
    platform: "linux",
    arch: "x64",
    repositoryRoot: "/trusted/repository",
    nodeExecutable: "/trusted/node/bin/node",
    bwrapPath: "/usr/bin/bwrap",
    prlimitPath: "/usr/bin/prlimit",
    shellPath: "/bin/sh",
    existsSync: () => true,
    realpathSync: (path) => path,
    verifyExecutable: ({ path }) => ({
      path,
      sha256: "a".repeat(64),
    }),
    execFileSync: (...execArguments) =>
      resolveTestExecutableOutput({
        executable: execArguments[0],
        args: execArguments[1],
      }),
    cgroupController,
    spawn: createSpawnHandler({
      spawnChild,
      onSpawn: (argumentsList) => {
        spawnCount += 1
        spawnArguments = argumentsList
      },
    }),
  })
  return {
    launcher,
    getCleanupCount: () => cleanupCount,
    getSpawnCount: () => spawnCount,
    getSpawnArguments: () => spawnArguments,
  }
}

test("sandbox cgroup is cleaned up when worker argument construction fails", () => {
  const harness = createLauncherHarness()

  assert.throws(() => harness.launcher({
    workerPath: "/outside/trusted/repository/worker.js",
    stdio: ["ignore", "ignore", "ignore", "ipc"],
    sandboxProfile: SANDBOX_PROFILE,
  }), {
    name: "TypeError",
  }, "Worker paths outside the trusted repository must fail closed")

  assert.equal(harness.getSpawnCount(), 0,
    "The sandbox process must not spawn after worker-path validation fails")
  assert.equal(harness.getCleanupCount(), 1,
    "The per-run cgroup must be cleaned up when argument construction fails")
})


test("sandbox setup failure reports when cgroup cleanup cannot be confirmed", () => {
  const cleanupError = new Error("cgroup directory removal failed")
  const harness = createLauncherHarness({ cleanupError })

  assert.throws(() => harness.launcher({
    workerPath: "/outside/trusted/repository/worker.js",
    stdio: ["ignore", "ignore", "ignore", "ipc"],
    sandboxProfile: SANDBOX_PROFILE,
  }), (error) => {
    assert.match(error.message, /cgroup cleanup could not be confirmed/i,
      "The setup error must report that sandbox resource cleanup failed")
    assert.ok(error instanceof AggregateError,
      "The setup and cleanup failures must both remain available as causes")
    assert.equal(error.cause, cleanupError,
      "The cleanup failure must remain the aggregate cause")
    assert.equal(error.errors[0].name, "TypeError",
      "The original worker-path setup failure must remain in the aggregate errors")
    assert.equal(error.errors[1], cleanupError,
      "The original cgroup cleanup failure must remain in the aggregate errors")
    return true
  }, "Sandbox setup must not hide a failed cgroup cleanup")

  assert.equal(harness.getSpawnCount(), 0,
    "A worker with an invalid path must never spawn when cleanup also fails")
  assert.equal(harness.getCleanupCount(), 1,
    "The failed cleanup attempt must be observable and must not be silently retried as success")
})


test("launcher retains child cleanup handle when seccomp setup and cgroup cleanup fail", () => {
  const cleanupError = new Error("cgroup directory removal failed")
  const seccompError = new Error("seccomp filter IPC setup failed")
  const child = new EventEmitter()
  child.stdio = []
  child.stdio[4] = {
    once() {},
    end() {
      throw seccompError
    },
  }
  child.kill = () => true
  const harness = createLauncherHarness({
    cleanupError,
    spawnChild: child,
  })

  assert.throws(() => harness.launcher({
    workerPath: "/trusted/repository/apps/harvester/src/infrastructure/scenario-runner/scenario-worker.js",
    stdio: ["ignore", "ignore", "ignore", "ipc"],
    sandboxProfile: SANDBOX_PROFILE,
  }), (error) => {
    assert.match(error.message, /cgroup cleanup could not be confirmed/i)
    assert.equal(error.cause, cleanupError)
    assert.equal(error.errors[0], seccompError,
      "The original seccomp setup failure must remain in the aggregate errors")
    assert.equal(error.errors[1], cleanupError,
      "The cgroup cleanup failure must remain in the aggregate errors")
    assert.equal(error.sandboxCleanupHandle, child,
      "A spawned worker must be retained when setup cleanup cannot be confirmed")
    assert.equal(error.sandboxCleanupError, cleanupError,
      "The cgroup cleanup failure must remain available for cancellation diagnostics")
    return true
  })

  assert.equal(harness.getSpawnCount(), 1)
  assert.equal(harness.getCleanupCount(), 1)
})


test("launcher retains cleanup-only handle when spawn and cgroup cleanup fail", () => {
  const cleanupError = new Error("cgroup directory removal failed")
  const harness = createLauncherHarness({ cleanupError })

  assert.throws(() => harness.launcher({
    workerPath: "/trusted/repository/apps/harvester/src/infrastructure/scenario-runner/scenario-worker.js",
    stdio: ["ignore", "ignore", "ignore", "ipc"],
    sandboxProfile: SANDBOX_PROFILE,
  }), (error) => {
    assert.match(error.message, /cgroup cleanup could not be confirmed/i)
    assert.equal(error.sandboxCleanupError, cleanupError)
    assert.equal(error.sandboxCleanupHandle.exitCode, 0,
      "A cleanup-only handle must not be mistaken for a live child process")
    assert.equal(typeof error.sandboxCleanupHandle.sandboxCleanup, "function",
      "The cgroup cleanup function must remain reachable for retry")
    return true
  })

  assert.equal(harness.getSpawnCount(), 1)
  assert.equal(harness.getCleanupCount(), 1)
})


test("Linux sandbox mounts canonical scenario definitions and executors read-only", () => {
  const child = new EventEmitter()
  child.stdio = []
  child.stdio[4] = {
    once() {},
    end() {},
  }
  const harness = createLauncherHarness({
    spawnChild: child,
  })

  harness.launcher({
    workerPath: "/trusted/repository/apps/harvester/test/scenarios/shared/scenario-worker-entry.js",
    stdio: ["ignore", "ignore", "ignore", "ipc"],
    sandboxProfile: SANDBOX_PROFILE,
  })

  const [, argumentsList] = harness.getSpawnArguments()
  assert.equal(hasReadOnlyBind({
    argumentsList,
    source: "/trusted/repository/apps/harvester/test/scenarios",
    target: "/workspace/coinzilla/apps/harvester/test/scenarios",
  }), true,
  "The OS sandbox must bind canonical scenario definitions and executors read-only at their repository-relative runtime path.")
  assert.equal(hasReadOnlyBind({
    argumentsList,
    source: "/trusted/repository/apps/harvester/test/bootstrap/broker-test-support.js",
    target: "/workspace/coinzilla/apps/harvester/test/bootstrap/broker-test-support.js",
  }), true,
  "The OS sandbox must bind the production-flow broker test support module read-only so the real Harvester composition can load.")
})


function filterIncludesSyscall({ filter, syscallNumber }) {
  for (let offset = 0; offset < filter.length; offset += 8) {
    if (filter.readUInt16LE(offset) === 0x15 &&
        filter.readUInt32LE(offset + 4) === syscallNumber) {
      return true
    }
  }
  return false
}

test("Linux seccomp denies clone3 and execve execution syscalls", () => {
  const architectures = [
    {
      arch: "x64",
      syscallNumbers: [435, 59],
    },
    {
      arch: "arm64",
      syscallNumbers: [435, 221],
    },
  ]

  for (const { arch, syscallNumbers } of architectures) {
    const filter = buildScenarioSeccompFilter({ arch })
    for (const syscallNumber of syscallNumbers) {
      assert.equal(filterIncludesSyscall({
        filter,
        syscallNumber,
      }), true,
      `The ${arch} seccomp filter must explicitly deny process execution syscall ${syscallNumber}.`)
    }
  }
})
