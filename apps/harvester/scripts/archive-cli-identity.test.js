import assert from "node:assert/strict"
import test from "node:test"
import { createHarvesterArchiveCliIdentity } from "./archive-cli-identity.js"

test("formats archive command identity using the supplied build metadata context", () => {
  let captured
  const identity = createHarvesterArchiveCliIdentity({
    application: "harvester-debug-archive",
    version: "1.2.3",
    packageDirectory: "/repo/apps/harvester",
    env: { SOURCE_COMMIT: "abc" },
    captureBuildMetadataImpl: (options) => {
      captured = options
      return {
        application: options.application,
        version: options.version,
        source: {
          commit: "a".repeat(40),
          workingTree: "clean",
        },
      }
    },
  })
  assert.deepEqual(captured, {
    application: "harvester-debug-archive",
    version: "1.2.3",
    cwd: "/repo/apps/harvester",
    env: { SOURCE_COMMIT: "abc" },
  })
  assert.equal(
    identity,
    `harvester-debug-archive 1.2.3 | commit ${"a".repeat(40)} | worktree clean | node ${process.version}`,
  )
})

test("formats missing source commits as unknown", () => {
  const identity = createHarvesterArchiveCliIdentity({
    application: "harvester-archive-push",
    version: "1.0.0",
    packageDirectory: "/repo/apps/harvester",
    captureBuildMetadataImpl: () => ({
      application: "harvester-archive-push",
      version: "1.0.0",
      source: { workingTree: "unknown" },
    }),
  })
  assert.match(identity, /commit unknown \| worktree unknown/)
})
