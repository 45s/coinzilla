import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { resolve } from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"

const repositoryRoot = resolve(fileURLToPath(new URL("..", import.meta.url)))
const reportScript = resolve(repositoryRoot, "scripts/report-source-reachability.js")

test("keeps JSON report output parseable and writes CLI identity to stderr", () => {
  const result = spawnSync(process.execPath, [reportScript, "--json"], {
    cwd: repositoryRoot,
    encoding: "utf8",
  })

  assert.equal(result.status, 0, result.stderr)
  assert.doesNotThrow(() => JSON.parse(result.stdout))
  assert.match(result.stderr, /report:source-reachability/)
})