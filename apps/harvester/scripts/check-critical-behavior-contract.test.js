import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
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

test("every release-critical production module has a behavior owner and coverage policy", () => {
  const contract = JSON.parse(readFileSync(new URL("../docs/testing/critical-behaviors.json", import.meta.url), "utf8"))
  const requiredModules = [
    "src/bootstrap/user-data/create-exchange-account-monitor-observer.js",
    "src/bootstrap/user-data/create-user-data-observation-handler.js",
    "src/bootstrap/user-data/create-user-data-recovery-handler.js",
    "src/bootstrap/user-data/create-user-data-status-handler.js",
    "src/ledger/application/ports/ledger-execution-query-repository.js",
    "src/ledger/infrastructure/resolve-ledger-sqlite-filename.js",
    "src/use-cases/create-candle-history-service.js",
    "src/use-cases/create-market-metadata-cache.js",
    "src/use-cases/create-trading-session.js",
    "src/use-cases/market-metadata-refresh-error.js",
    "src/use-cases/operator-control/read-operator-state.js",
    "src/use-cases/record-configuration-baseline.js",
    "src/use-cases/record-process-started.js",
    "src/use-cases/strategy-order-commitments.js",
    "src/use-cases/synchronize-account-history/constants.js",
    "src/use-cases/synchronize-account-history/index.js",
    "src/use-cases/synchronize-account-history/wait-before-request.js",
    "src/use-cases/trading-history/queries.js",
    "src/use-cases/trading-history/query-error.js",
  ]

  for (const sourcePath of requiredModules) {
    assert.ok(
      contract.behaviors.some((behavior) => behavior.sourceModules.includes(sourcePath)),
      `Critical production module ${sourcePath} must have an explicit behavior owner.`,
    )
    assert.ok(
      contract.moduleCoverage.some((entry) => entry.path === sourcePath),
      `Critical production module ${sourcePath} must have an explicit coverage policy.`,
    )
  }
})
