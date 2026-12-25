import assert from "node:assert/strict"
import test from "node:test"
import { isHarvesterProcessAlive, readHarvesterProcessStartedAt } from "./acquire-harvester-process-lock.js"

test("treats a reused PID as a different owner when its process started after the lock", () => {
  const lockStartedAt = "2026-12-24T23:07:37.284Z"
  const processStartedAt = "2026-12-26T00:00:00.000Z"
  const isAlive = isHarvesterProcessAlive({\n    pid: process.pid,\n    expectedStartedAt: lockStartedAt,\n    getProcessStartedAt: () => processStartedAt,\n  })

  assert.equal(isAlive, false, "A process created after the lock cannot be its original owner, even when the PID exists.")
})

test("retains a lock when the PID process predates the lock timestamp", () => {
  const lockStartedAt = "2026-12-24T23:07:37.284Z"
  const processStartedAt = "2026-12-24T22:00:00.000Z"
  const isAlive = isHarvesterProcessAlive({\n    pid: process.pid,\n    expectedStartedAt: lockStartedAt,\n    getProcessStartedAt: () => processStartedAt,\n  })

  assert.equal(isAlive, true, "A process that predates the lock may be its owner and must remain protected.")
})

test("fails closed when process start identity cannot be established", () => {
  const isAlive = isHarvesterProcessAlive({\n    pid: process.pid,\n    expectedStartedAt: "2026-12-24T23:07:37.284Z",\n    getProcessStartedAt: () => null,\n  })

  assert.equal(isAlive, true, "Unknown process creation time must not make a potentially live owner reclaimable.")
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
