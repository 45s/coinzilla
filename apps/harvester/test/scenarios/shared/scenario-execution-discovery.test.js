import assert from "node:assert/strict"
import { readdir } from "node:fs/promises"
import { join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const scenarioRoot = fileURLToPath(new URL("../", import.meta.url))

async function findExecutionTests({ directory }) {
  const entries = await readdir(directory, { withFileTypes: true })
  const files = []

  for (const entry of entries) {
    const entryPath = join(directory, entry.name)
    if (entry.isDirectory()) {
      files.push(...await findExecutionTests({ directory: entryPath }))
    } else if (entry.isFile() && entry.name === "execution.test.js") {
      files.push(entryPath)
    }
  }

  return files.sort()
}

const executionTests = await findExecutionTests({
  directory: scenarioRoot,
})

assert.ok(
  executionTests.length > 0,
  "The scenario suite must discover at least one per-case execution.test.js file.",
)

for (const executionTest of executionTests) {
  await import(pathToFileURL(executionTest).href)
}
