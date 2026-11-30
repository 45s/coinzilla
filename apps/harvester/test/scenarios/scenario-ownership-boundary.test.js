import assert from "node:assert/strict"
import { readdirSync, readFileSync } from "node:fs"
import { dirname, join, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import test from "node:test"

const harvesterRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..")
const legacyScenarioSourceRoot = join(harvesterRoot, "src/application/scenarios")
const canonicalScenarioRoot = join(harvesterRoot, "test/scenarios")
const genericScenarioRunnerRoot = join(harvesterRoot, "src/infrastructure/scenario-runner")

const LEGACY_SOURCE_FILES = new Set([
  "conservative/catalog/cg-conservative-scenario-catalog.part-four.js",
  "conservative/catalog/cg-conservative-scenario-catalog.part-one.js",
  "conservative/catalog/cg-conservative-scenario-catalog.part-three.js",
  "conservative/catalog/cg-conservative-scenario-catalog.part-two.js",
  "conservative/filter-lifecycle-executor.js",
  "conservative/index.js",
  "conservative/scenario-executor.js",
  "recovery-seller/runtime-scenario.js",
  "recovery-seller/scenario-adapter.js",
])

function collectJavaScriptFiles(directory) {
  return readdirSync(directory, {
    withFileTypes: true,
  }).flatMap((entry) => {
    const entryPath = join(directory, entry.name)
    if (entry.isDirectory()) {
      return collectJavaScriptFiles(entryPath)
    }
    return entry.isFile() && entry.name.endsWith(".js")
      ? [entryPath]
      : []
  })
}

test("new scenario-specific source files are not added under src/application/scenarios", () => {
  const sourceFiles = collectJavaScriptFiles(legacyScenarioSourceRoot)
    .map((filePath) => relative(legacyScenarioSourceRoot, filePath).split("\\").join("/"))
  const unapprovedFiles = sourceFiles.filter((filePath) => !LEGACY_SOURCE_FILES.has(filePath))

  assert.deepEqual(
    unapprovedFiles,
    [],
    "Scenario definitions, executors, fixtures, catalogues and oracles belong in test/scenarios; add no new source-tree scenario files. Migrate legacy files and remove their allowlist entries instead.",
  )
  assert.equal(
    sourceFiles.includes("conservative/ada-recovery-scenario.js"),
    false,
    "The ADA scenario executor must remain owned by the canonical test/scenarios suite, not src/application/scenarios.",
  )
})

test("canonical scenario files do not hide source-owned scenario implementations behind re-exports", () => {
  const scenarioFiles = collectJavaScriptFiles(canonicalScenarioRoot)
  const misplacedReExports = scenarioFiles.flatMap((filePath) => {
    const source = readFileSync(filePath, "utf8")
    return /export\s*\{[^}]+\}\s*from\s*["'][^"']*src\/application\/scenarios\//s.test(source)
      ? [relative(canonicalScenarioRoot, filePath).split("\\").join("/")]
      : []
  })

  assert.deepEqual(
    misplacedReExports,
    [],
    "A test/scenarios re-export is not a canonical scenario implementation. Move the implementation into the owning scenario directory and import production modules from src.",
  )
})

test("generic scenario-runner infrastructure owns no strategy-specific adapters or catalogues", () => {
  const sourceFiles = collectJavaScriptFiles(genericScenarioRunnerRoot)
    .filter((filePath) => !filePath.endsWith(".test.js"))
  const strategyOwnedFiles = sourceFiles.filter((filePath) =>
    /(?:^|\\/)(?:rs|cg-conservative)-.*(?:adapter|catalog)/i.test(filePath) ||
    filePath.endsWith("scenario-worker-adapters.js"))
  const strategyOwnedImports = sourceFiles.flatMap((filePath) => {
    const source = readFileSync(filePath, "utf8")
    return /src\\/application\\/scenarios\\/|(?:recovery-seller|conservative)\\/(?:scenario-adapter|runtime-scenario|scenario-executor)/i.test(source)
      ? [relative(genericScenarioRunnerRoot, filePath).split("\\\\").join("/")]
      : []
  })

  assert.deepEqual(
    strategyOwnedFiles,
    [],
    "Scenario-specific adapters and catalogues belong under test/scenarios, never src/infrastructure/scenario-runner.",
  )
  assert.deepEqual(
    strategyOwnedImports,
    [],
    "Generic scenario-runner infrastructure must not import strategy-owned scenario implementations.",
  )
})
