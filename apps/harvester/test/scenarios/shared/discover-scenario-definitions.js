import { readdir } from "node:fs/promises"
import { join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

import { isCanonicalScenarioDefinition } from "./define-scenario.js"

async function findScenarioFiles({ directory }) {
  const entries = await readdir(directory, { withFileTypes: true })
  const files = []

  for (const entry of entries) {
    const entryPath = join(directory, entry.name)
    if (entry.isDirectory()) {
      files.push(...await findScenarioFiles({ directory: entryPath }))
    } else if (entry.isFile() && entry.name === "scenario.js") {
      files.push(entryPath)
    }
  }

  return files
}

export async function discoverScenarioDefinitions({ rootUrl }) {
  const rootDirectory = fileURLToPath(rootUrl)
  const scenarioFiles = (await findScenarioFiles({
    directory: rootDirectory,
  })).sort()
  const scenarios = []

  for (const scenarioFile of scenarioFiles) {
    const scenarioModule = await import(pathToFileURL(scenarioFile).href)
    const definitions = Object.values(scenarioModule).filter(
      isCanonicalScenarioDefinition,
    )

    if (definitions.length !== 1) {
      throw new Error(
        `Expected exactly one canonical scenario definition in ${scenarioFile}; found ${definitions.length}.`,
      )
    }

    scenarios.push(definitions[0])
  }

  return Object.freeze(scenarios)
}
