import assert from "node:assert/strict"
import { existsSync } from "node:fs"
import { readFile, readdir } from "node:fs/promises"
import { dirname, join, relative } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import test from "node:test"

import { conservativeScenarioRegistry } from "../conservative/registry/index.js"
import { legacyPositionReducerScenarioRegistry } from "../legacy-position-reducer/registry/index.js"

const scenarioRoot = join(dirname(fileURLToPath(import.meta.url)), "..")
const packagePath = new URL("../../../package.json", import.meta.url)
const executionDiscoveryPath = new URL(
  "./scenario-execution-discovery.test.js",
  import.meta.url,
)

async function collectScenarioDefinitionFiles(directory) {
  const entries = await readdir(directory, { withFileTypes: true })
  const nested = await Promise.all(entries.map(async (entry) => {
    const entryPath = join(directory, entry.name)
    if (entry.isDirectory()) {
      return collectScenarioDefinitionFiles(entryPath)
    }
    return entry.isFile() && entry.name === "scenario.js"
      ? [entryPath]
      : []
  }))
  return nested.flat().sort()
}

async function assertScenarioExecutionContract({ scenarioPath, executionPath, strategyName }) {
  const scenarioSource = await readFile(scenarioPath, "utf8")
  const executionSource = await readFile(executionPath, "utf8")
  assert.match(
    scenarioSource,
    /shared\/define-scenario\.js|-factory\.js/,
    `${strategyName} per-case definitions must use the shared defineScenario factory directly or through a shared factory.`,
  )
  assert.match(
    executionSource,
    /from ["']\.\/scenario\.js["']/,
    "A per-case test must import its sibling canonical scenario.",
  )
  const scenarioModule = await import(pathToFileURL(scenarioPath).href)
  const scenario = scenarioModule.scenario ??
    scenarioModule.default ??
    Object.values(scenarioModule).find((value) => value && typeof value === "object" &&
      typeof value.id === "string")
  assert.ok(scenario, `Canonical scenario export is missing: ${scenarioPath}`)
  if (["RS-006", "RS-007", "RS-008"].includes(scenario.family)) {
    const repositoryRoot = join(scenarioRoot, "../../../../")
    const expectedTestPath = relative(repositoryRoot, executionPath).replaceAll("\\", "/")
    assert.equal(
      scenario.test?.file,
      expectedTestPath,
      `${scenario.id} must map to its own sibling HSR execution.test.js, not a legacy flat test file.`,
    )
  }
  if (scenario.executable === true) {
    assert.match(
      executionSource,
      /executeWithHsr/,
      "An executable per-case test must execute the canonical scenario through HSR.",
    )
    return
  }
  assert.equal(scenario.executionStatus, "BLOCKED",
    "A non-executable canonical scenario must declare BLOCKED readiness.")
  assert.match(
    executionSource,
    /executionStatus/,
    "A blocked per-case test must assert its non-executable readiness contract.",
  )
}

test("LPR scenario definitions use the canonical strategy-owned directory", () => {
  assert.equal(existsSync(join(scenarioRoot, "recovery-seller")), false,
    "The obsolete Recovery Seller scenario namespace must not remain after the LPR migration.")
  assert.equal(existsSync(join(scenarioRoot, "legacy-position-reducer")), true,
    "Legacy Position Reducer scenarios must live under their canonical strategy namespace.")
})

test("every canonical business scenario has a sibling HSR execution or explicit blocked-readiness test", async () => {
  const strategyRoots = [
    {
      name: "Legacy Position Reducer",
      directory: join(scenarioRoot, "legacy-position-reducer"),
      expectedCount: 132,
    },
    {
      name: "Conservative",
      directory: join(scenarioRoot, "conservative"),
      expectedCount: 23,
    },
  ]

  for (const strategy of strategyRoots) {
    const scenarioFiles = await collectScenarioDefinitionFiles(strategy.directory)
    assert.equal(
      scenarioFiles.length,
      strategy.expectedCount,
      `${strategy.name} must have one per-case scenario.js for every canonical business case.`,
    )

    for (const scenarioPath of scenarioFiles) {
      const executionPath = scenarioPath.replace(/scenario\.js$/, "execution.test.js")
      assert.ok(
        existsSync(executionPath),
        `${strategy.name} scenario is missing its sibling HSR execution.test.js: ${scenarioPath}`,
      )
      await assertScenarioExecutionContract({
        scenarioPath,
        executionPath,
        strategyName: strategy.name,
      })
    }
  }

  assert.equal(
    legacyPositionReducerScenarioRegistry.length,
    132,
    "The canonical Legacy Position Reducer registry must discover every per-case scenario definition.",
  )
  assert.equal(
    conservativeScenarioRegistry.length,
    23,
    "The canonical Conservative registry must discover every per-case scenario definition.",
  )
})

test("every TEST-MAPPED LPR subcase points to a named sibling HSR execution test", async () => {
  const repositoryRoot = join(scenarioRoot, "../../../../")
  const missing = []
  for (const scenario of legacyPositionReducerScenarioRegistry) {
    for (const subcase of scenario.subcases ?? []) {
      if (subcase.status !== "TEST-MAPPED" && subcase.status !== "VERIFIED") {
        continue
      }
      const testFile = subcase.test?.file
      const testTitle = subcase.test?.title
      if (!testFile || !testTitle) {
        missing.push(`${scenario.id}/${subcase.id}: missing test file/title mapping`)
        continue
      }
      const testPath = join(repositoryRoot, testFile)
      if (!existsSync(testPath)) {
        missing.push(`${scenario.id}/${subcase.id}: test file does not exist: ${testFile}`)
        continue
      }
      const source = await readFile(testPath, "utf8")
      if (!testFile.endsWith("/execution.test.js") || !source.includes("executeWithHsr")) {
        missing.push(`${scenario.id}/${subcase.id}: mapped test is not a per-case HSR execution: ${testFile}`)
      }
      if (!source.includes(testTitle)) {
        missing.push(`${scenario.id}/${subcase.id}: HSR test title is not present: ${testTitle}`)
      }
    }
  }
  assert.deepEqual(
    missing,
    [],
    "A TEST-MAPPED/VERIFIED subcase must have its own named, executable HSR evidence; a legacy flat unit/integration test is not scenario coverage.",
  )
})

test("strategy registries recursively discover per-case definitions without manual test-list edits", async () => {
  const legacyPositionReducerRegistrySource = await readFile(
    new URL("../legacy-position-reducer/registry/index.js", import.meta.url),
    "utf8",
  )
  const conservativeRegistrySource = await readFile(
    new URL("../conservative/registry/index.js", import.meta.url),
    "utf8",
  )
  const packageJson = JSON.parse(await readFile(packagePath, "utf8"))
  const executionDiscoverySource = await readFile(executionDiscoveryPath, "utf8")
  const { targetedTestFiles } = packageJson.config
  const legacyPositionReducerScenarioSupport = await readdir(
    join(scenarioRoot, "legacy-position-reducer", "scenarios"),
    { withFileTypes: true },
  )

  assert.match(legacyPositionReducerRegistrySource, /discoverScenarioDefinitions/)
  assert.match(conservativeRegistrySource, /discoverScenarioDefinitions/)
  assert.doesNotMatch(
    conservativeRegistrySource,
    /from ["']\.\.\/(?:accounting|balances|buy|configuration|decisions|errors|events|fees|filters|market|partial-fills|persistence|recovery|runtime|safety|sell)\//,
    "The Conservative registry must not maintain a manual category-index import list.",
  )
  assert.ok(
    legacyPositionReducerScenarioSupport.every((entry) => entry.isFile() && entry.name.endsWith("-factory.js")),
    "Legacy Position Reducer scenario support may contain shared factories, not duplicate category scenario arrays.",
  )
  assert.ok(
    legacyPositionReducerScenarioRegistry.some(({ id }) => id === "RS-005-016"),
    "The shared registry must discover the per-case Legacy Position Reducer definition for DSR and HSR.",
  )
  assert.ok(
    conservativeScenarioRegistry.some(({ id }) => id === "CON-ACCOUNTING-001"),
    "The shared registry must discover the per-case Conservative definition for DSR and HSR.",
  )
  assert.match(
    executionDiscoverySource,
    /execution\.test\.js/,
    "The shared test discovery entry point must discover per-case execution.test.js files.",
  )
  assert.ok(
    targetedTestFiles.includes("test/scenarios/shared/scenario-execution-discovery.test.js"),
    "The targeted suite must run the shared scenario-test discovery entry point.",
  )
  assert.ok(
    !targetedTestFiles.some((path) => path.endsWith("/execution.test.js")),
    "Individual per-case execution tests must not require manual targetedTestFiles registration.",
  )
})
