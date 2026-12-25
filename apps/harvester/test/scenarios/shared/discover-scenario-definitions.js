import { readFile, readdir } from "node:fs/promises"
import { dirname, join, relative, sep } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

import { defineScenario, isCanonicalScenarioDefinition } from "./define-scenario.js"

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

async function resolvePerCaseTestMapping({ definition, scenarioFile }) {
  const executionTestFile = join(dirname(scenarioFile), "execution.test.js")
  let source

  try {
    source = await readFile(executionTestFile, "utf8")
  } catch (error) {
    if (error.code === "ENOENT") {
      return definition
    }
    throw error
  }

  const match = source.match(/\btest\s*\(\s*(?:(["'])(.*?)\1|`([^`]+)`)/)
  if (!match) {
    throw new Error(
      `Expected a named test in per-case execution file ${executionTestFile}.`,
    )
  }

  const title = (match[2] ?? match[3])
    .replaceAll("${scenario.id}", definition.id)
    .replaceAll("${scenario.name}", definition.name)
    .replaceAll("${scenario.title}", definition.title ?? definition.name)
  const test = {
    file: relative(
      fileURLToPath(new URL("../../../../../", import.meta.url)),
      executionTestFile,
    ).split(sep).join("/"),
    title,
  }
  const isBlocked = definition.status === "BLOCKED" || definition.status === "UNSUPPORTED"
  const subcases = definition.subcases?.map((subcase) => ({
    ...subcase,
    test: subcase.status === "BLOCKED" || subcase.status === "UNSUPPORTED"
      ? null
      : test,
  }))

  return defineScenario({
    ...definition,
    test: isBlocked ? definition.test : test,
    ...(subcases ? { subcases } : {}),
  })
}

export async function discoverScenarioDefinitions({ rootUrl }) {
  const rootDirectory = fileURLToPath(rootUrl)
  const scenarioFiles = (await findScenarioFiles({
    directory: rootDirectory,
  })).sort()
  const scenarios = []

  for (const scenarioFile of scenarioFiles) {
    const scenarioModule = await import(pathToFileURL(scenarioFile).href)
    const definitions = [...new Set(Object.values(scenarioModule).filter(
      isCanonicalScenarioDefinition,
    ))]

    if (definitions.length !== 1) {
      throw new Error(
        `Expected exactly one canonical scenario definition in ${scenarioFile}; found ${definitions.length}.`,
      )
    }

    scenarios.push(await resolvePerCaseTestMapping({
      definition: definitions[0],
      scenarioFile,
    }))
  }

  return Object.freeze(scenarios)
}
