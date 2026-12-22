import assert from "node:assert/strict"
import test from "node:test"

import { assertRepositoryModuleCyclePolicy } from "./repository-module-cycle-policy.js"

test("accepts a repository dependency graph with no cycles", () => {
  assert.deepEqual(assertRepositoryModuleCyclePolicy({ cycles: [] }), {
    status: "passed",
    cycleCount: 0,
  })
})

test("rejects repository dependency cycles with actionable module paths", () => {
  assert.throws(
    () => assertRepositoryModuleCyclePolicy({
      cycles: [
        ["apps/harvester/src/domain/a.js", "apps/harvester/src/domain/b.js"],
        ["packages/utils/src/index.js"],
      ],
    }),
    /Repository module dependency cycles are forbidden[\s\S]*apps\/harvester\/src\/domain\/a\.js[\s\S]*packages\/utils\/src\/index\.js/,
  )
})

test("rejects malformed cycle reports instead of silently passing", () => {
  assert.throws(
    () => assertRepositoryModuleCyclePolicy({ cycles: undefined }),
    /cycles must be an array/,
  )
})
