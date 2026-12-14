import assert from "node:assert/strict"
import path from "node:path"
import test from "node:test"

import { readChangedFiles } from "./check-critical-behavior-contract.js"

test("changed-file discovery does not invoke Git when comparison SHAs are unavailable", () => {
  let gitWasCalled = false
  const files = readChangedFiles({
    env: {},
    runGit: () => {
      gitWasCalled = true
      return {
        status: 0,
        stdout: "",
        stderr: "",
        error: null,
      }
    },
  })

  assert.deepEqual(files, [], "missing comparison SHAs must preserve the empty changed-file set")
  assert.equal(gitWasCalled, false, "Git must not run when CI has not supplied both comparison SHAs")
})

test("changed-file discovery parses NUL-delimited paths and strips the Harvester root", () => {
  let gitOptions
  const files = readChangedFiles({
    env: {
      GITHUB_BASE_SHA: "base-sha",
      GITHUB_HEAD_SHA: "head-sha",
    },
    runGit: (options) => {
      gitOptions = options
      return {
        status: 0,
        stdout: "apps/harvester/src/domain/example.js\0apps/harvester/test/example.test.js\0",
        stderr: "",
        error: null,
      }
    },
  })

  assert.deepEqual(
    files,
    ["src/domain/example.js", "test/example.test.js"],
    "changed paths must remain NUL-safe and relative to the Harvester package root",
  )
  assert.deepEqual(
    gitOptions.args,
    ["diff", "--find-renames", "--diff-filter=ACMRT", "--name-only", "-z", "base-sha...head-sha"],
    "changed-file discovery must preserve its exact Git diff contract",
  )
  assert.equal(
    path.basename(gitOptions.cwd),
    "harvester",
    "the Git comparison must run from the Harvester package root",
  )
})

test("changed-file discovery propagates Git failures instead of treating them as no changes", () => {
  const failure = new Error("Git comparison failed")

  assert.throws(
    () => readChangedFiles({
      env: {
        GITHUB_BASE_SHA: "base-sha",
        GITHUB_HEAD_SHA: "head-sha",
      },
      runGit: () => ({
        status: 128,
        stdout: "",
        stderr: failure.message,
        error: failure,
      }),
    }),
    (error) => error === failure,
    "a failed Git diff must remain a failed policy check rather than silently skipping changed files",
  )
})
