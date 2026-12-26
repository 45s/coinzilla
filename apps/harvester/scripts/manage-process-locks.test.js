import assert from "node:assert/strict"
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import test from "node:test"
import {
  runHarvesterProcessLockCli,
  runHarvesterProcessLockCommand,
} from "./manage-process-locks.js"

async function createLockFixture({
  testContext,
  ownerOverrides = {},
}) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "harvester-lock-cli-"))
  testContext.after(() => rm(directory, {
    recursive: true,
    force: true,
  }))
  const filename = ".harvester-trading-test.lock"
  const lockPath = path.join(directory, filename)
  await writeFile(lockPath, JSON.stringify({
    pid: 456789,
    hostname: os.hostname(),
    startedAt: "2026-12-24T23:07:37.284Z",
    token: "fixture-token",
    ...ownerOverrides,
  }))
  return {
    directory,
    filename,
    lockPath,
  }
}

test("inspects locks without removing stale candidates by default", async (testContext) => {
  const fixture = await createLockFixture({
    testContext,
  })
  const output = []
  const exitCode = await runHarvesterProcessLockCommand({
    args: [],
    lockDirectory: fixture.directory,
    isProcessAlive: () => false,
    writeOutput: (value) => output.push(value),
    writeError: (value) => output.push(value),
  })

  assert.equal(
    exitCode,
    0,
    "Read-only inspection should succeed when it identifies a stale candidate.",
  )
  assert.equal(
    JSON.parse(output[0]).locks[0].status,
    "STALE_CANDIDATE",
    "Inspection must report the stale candidate without deleting it.",
  )
  assert.equal(
    (await readdir(fixture.directory)).includes(fixture.filename),
    true,
    "Default inspection must preserve every lock file.",
  )
})

test("removes only confirmed stale locks when explicitly requested", async (testContext) => {
  const fixture = await createLockFixture({
    testContext,
  })
  const output = []
  const exitCode = await runHarvesterProcessLockCommand({
    args: ["--remove-stale"],
    lockDirectory: fixture.directory,
    isProcessAlive: () => false,
    writeOutput: (value) => output.push(value),
    writeError: (value) => output.push(value),
  })

  assert.equal(
    exitCode,
    0,
    "Explicit stale cleanup should succeed for a confirmed dead owner.",
  )
  assert.equal(
    JSON.parse(output[0]).locks[0].status,
    "REMOVED",
    "Cleanup must report a confirmed stale lock as removed.",
  )
  await assert.rejects(
    readFile(fixture.lockPath, "utf8"),
    { code: "ENOENT" },
    "Confirmed stale lock should be removed.",
  )
})

test("retains live, foreign-host and malformed locks", async (testContext) => {
  const live = await createLockFixture({
    testContext,
    ownerOverrides: {
      pid: 456790,
    },
  })
  const foreign = await createLockFixture({
    testContext,
    ownerOverrides: {
      hostname: "another-host",
    },
  })
  const malformed = await createLockFixture({
    testContext,
  })
  await writeFile(malformed.lockPath, "{broken")

  for (const fixture of [live, foreign, malformed]) {
    const exitCode = await runHarvesterProcessLockCommand({
      args: ["--remove-stale"],
      lockDirectory: fixture.directory,
      isProcessAlive: () => true,
      writeOutput: () => undefined,
      writeError: () => undefined,
    })
    assert.equal(
      exitCode,
      2,
      "Ambiguous, foreign, or live owners must be reported as blocked.",
    )
    await assert.doesNotReject(
      readFile(fixture.lockPath, "utf8"),
      "Unsafe lock candidates must remain untouched.",
    )
  }
})


test("prints source identity before a side-effect-free --version exit", async () => {
  const identityCalls = []
  const output = []
  const errors = []
  const exitCode = await runHarvesterProcessLockCli({
    args: ["--version"],
    lockDirectory: path.join(os.tmpdir(), "harvester-process-lock-version-must-not-inspect"),
    printIdentity: (identity) => identityCalls.push(identity),
    identityStdout: { write: (value) => output.push(value) },
    writeOutput: () => assert.fail("The --version path must not inspect or print lock data."),
    writeError: (value) => errors.push(value),
  })

  assert.equal(exitCode, 0, "The side-effect-free version command must succeed.")
  assert.equal(identityCalls.length, 1, "The command must print exactly one source identity banner.")
  assert.equal(identityCalls[0].scriptName, "harvester:process-locks")
  assert.deepEqual(output, [], "The injected identity printer owns banner output.")
  assert.deepEqual(errors, [], "A successful version command must not report errors.")
})
