import assert from "node:assert/strict"
import test from "node:test"

import { createHarvesterArchiveCliIdentity } from "./archive-cli-identity.js"

const commit = "a".repeat(40)

test("formats archive identity through the repository-wide checkout identity resolver", () => {
  let captured
  const identity = createHarvesterArchiveCliIdentity({
    application: "harvester-debug-archive",
    packageDirectory: "/repo/apps/harvester",
    resolveCliIdentityImpl: (options) => {
      captured = options
      return {
        packageName: "@coinzilla/harvester",
        scriptName: options.scriptName,
        packageVersion: "1.2.3",
        commitSha: commit,
        worktree: "clean",
        nodeVersion: process.version,
      }
    },
  })

  assert.deepEqual(captured, {
    packageRoot: "/repo/apps/harvester",
    repositoryRoot: "/repo",
    scriptName: "harvester-debug-archive",
  }, "archive identity must delegate exact-checkout discovery to the shared CLI identity resolver")
  assert.equal(
    identity,
    `harvester-debug-archive 1.2.3 | commit ${commit} | worktree clean | node ${process.version}`,
    "the shared resolver migration must preserve the existing archive CLI identity output format",
  )
})

test("formats unavailable source metadata explicitly as unknown", () => {
  const identity = createHarvesterArchiveCliIdentity({
    application: "harvester-archive-push",
    packageDirectory: "/repo/apps/harvester",
    resolveCliIdentityImpl: () => ({
      packageName: "@coinzilla/harvester",
      scriptName: "harvester-archive-push",
      packageVersion: "1.0.0",
      commitSha: null,
      worktree: "unknown",
      nodeVersion: process.version,
    }),
  })

  assert.match(
    identity,
    /commit unknown \\| worktree unknown/,
    "archive identity must disclose unavailable Git metadata without substituting build environment values",
  )
})
