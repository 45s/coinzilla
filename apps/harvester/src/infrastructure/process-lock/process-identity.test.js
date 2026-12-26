import assert from "node:assert/strict"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import test from "node:test"
import {
  acquireHarvesterProcessLock,
  isHarvesterProcessAlive,
  readHarvesterProcessStartedAt,
} from "./acquire-harvester-process-lock.js"

test("treats a reused PID as a different owner when its process started after the lock", () => {
  const lockStartedAt = "2026-12-24T23:07:37.284Z"
  const processStartedAt = "2026-12-26T00:00:00.000Z"
  const isAlive = isHarvesterProcessAlive({
    pid: process.pid,
    expectedStartedAt: lockStartedAt,
    allowClockSkew: true,
    getProcessStartedAt: () => processStartedAt,
  })

  assert.equal(
    isAlive,
    false,
    "A process created after the legacy lock timestamp cannot be its original owner.",
  )
})

test("retains the same process when its persisted OS creation timestamp matches", () => {
  const processStartedAt = "2026-12-24T22:00:00.000Z"
  const isAlive = isHarvesterProcessAlive({
    pid: process.pid,
    expectedStartedAt: processStartedAt,
    getProcessStartedAt: () => processStartedAt,
  })

  assert.equal(
    isAlive,
    true,
    "The process whose exact OS creation timestamp matches the lock owner must remain protected.",
  )
})

test("fails closed when process start identity cannot be established", () => {
  const isAlive = isHarvesterProcessAlive({
    pid: process.pid,
    expectedStartedAt: "2026-12-24T23:07:37.284Z",
    getProcessStartedAt: () => null,
  })

  assert.equal(
    isAlive,
    true,
    "Unknown process creation time must not make a potentially live owner reclaimable.",
  )
})

test("reads the operating-system start time for the current Harvester host process", () => {
  const processStartedAt = readHarvesterProcessStartedAt(process.pid)

  assert.equal(
    Number.isFinite(Date.parse(processStartedAt)),
    true,
    "The supported host process inspector must return a parseable process creation timestamp.",
  )
  assert.equal(
    Date.parse(processStartedAt) <= Date.now(),
    true,
    "A process creation timestamp cannot be in the future.",
  )
})

test("checks process creation identity when PID signaling is denied", () => {
  const lockStartedAt = "2026-12-24T23:07:37.284Z"
  const processStartedAt = "2026-12-26T00:00:00.000Z"
  const isAlive = isHarvesterProcessAlive({
    pid: process.pid,
    expectedStartedAt: lockStartedAt,
    allowClockSkew: true,
    getProcessStartedAt: () => processStartedAt,
    checkProcessExists: () => {
      throw Object.assign(new Error("Access denied"), {
        code: "EPERM",
      })
    },
  })

  assert.equal(
    isAlive,
    false,
    "A readable creation timestamp must still identify a reused PID when signal access is denied.",
  )
})

test("allows OS timestamp rounding for legacy locks without persisted process identity", () => {
  const lockStartedAt = "2026-12-24T23:07:37.284Z"
  const processStartedAt = "2026-12-24T23:07:37.290Z"
  const isAlive = isHarvesterProcessAlive({
    pid: process.pid,
    expectedStartedAt: lockStartedAt,
    allowClockSkew: true,
    getProcessStartedAt: () => processStartedAt,
  })

  assert.equal(
    isAlive,
    true,
    "A process started within OS timestamp precision of a legacy lock must be retained conservatively.",
  )
})

test("persists the operating-system process creation timestamp in each new lock", async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "harvester-process-identity-"))
  try {
    const acquired = await acquireHarvesterProcessLock({
      directory,
    })
    assert.equal(
      acquired.ok,
      true,
      "A process with a readable OS identity must acquire its process lock.",
    )
    const owner = JSON.parse(await readFile(acquired.lockPath, "utf8"))
    assert.equal(
      owner.processStartedAt,
      readHarvesterProcessStartedAt(process.pid),
      "New lock ownership must persist the exact OS process creation timestamp.",
    )
    assert.equal(
      (await acquired.release()).ok,
      true,
      "The process identity fixture must release its lock cleanly.",
    )
  } finally {
    await rm(directory, {
      recursive: true,
      force: true,
    })
  }
})
