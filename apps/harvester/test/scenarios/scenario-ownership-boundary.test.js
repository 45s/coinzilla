import assert from "node:assert/strict"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { dirname, isAbsolute, join, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import test from "node:test"

const harvesterRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..")
const legacyScenarioSourceRoot = join(harvesterRoot, "src/application/scenarios")
const canonicalScenarioRoot = join(harvesterRoot, "test/scenarios")
const genericScenarioRunnerRoot = join(harvesterRoot, "src/infrastructure/scenario-runner")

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
  const sourceFiles = existsSync(legacyScenarioSourceRoot)
    ? collectJavaScriptFiles(legacyScenarioSourceRoot)
      .map((filePath) => relative(legacyScenarioSourceRoot, filePath).split("\\").join("/"))
    : []

  assert.deepEqual(
    sourceFiles,
    [],
    "All scenario-specific definitions, executors, fixtures, catalogues and oracles must live under test/scenarios. No legacy source-tree allowlist is permitted.",
  )
  assert.equal(
    sourceFiles.includes("conservative/ada-recovery-scenario.js"),
    false,
    "The ADA scenario executor must remain owned by the canonical test/scenarios suite, not src/application/scenarios.",
  )
})

test("all strategy scenario definitions use the single shared defineScenario factory", () => {
  const scenarioFiles = collectJavaScriptFiles(canonicalScenarioRoot)
    .filter((filePath) => !filePath.endsWith("scenario-ownership-boundary.test.js"))
  const factoryFiles = scenarioFiles
    .filter((filePath) => filePath.endsWith("define-scenario.js"))
    .map((filePath) => relative(canonicalScenarioRoot, filePath).split(String.fromCharCode(92)).join("/"))
    .sort()
  const strategyScenarioFiles = collectJavaScriptFiles(canonicalScenarioRoot)
    .filter((filePath) => filePath.endsWith("/scenario.js"))
  const recoverySellerFactoryFiles = collectJavaScriptFiles(
    join(canonicalScenarioRoot, "recovery-seller/scenarios"),
  ).filter((filePath) => filePath.endsWith("-factory.js"))
  const nonFactoryRecoverySellerScenarioModules = collectJavaScriptFiles(
    join(canonicalScenarioRoot, "recovery-seller/scenarios"),
  ).filter((filePath) => !filePath.endsWith("-factory.js"))
  const missingSharedFactory = [
    ...strategyScenarioFiles.flatMap((filePath) => {
      const source = readFileSync(filePath, "utf8")
      const usesSharedFactory = source.includes("shared/define-scenario.js") ||
        /from\\s*["'][^"']+-factory\\.js["']/.test(source)
      return usesSharedFactory
        ? []
        : [relative(canonicalScenarioRoot, filePath).split(String.fromCharCode(92)).join("/")]
    }),
    ...recoverySellerFactoryFiles.flatMap((filePath) => {
      const source = readFileSync(filePath, "utf8")
      return source.includes("shared/define-scenario.js")
        ? []
        : [relative(canonicalScenarioRoot, filePath).split(String.fromCharCode(92)).join("/")]
    }),
  ]
  const legacyFactoryNames = scenarioFiles.flatMap((filePath) => {
    const source = readFileSync(filePath, "utf8")
    return source.includes("defineRecoverySellerScenario") ||
      source.includes("defineConservativeScenario")
      ? [relative(canonicalScenarioRoot, filePath).split(String.fromCharCode(92)).join("/")]
      : []
  })

  assert.deepEqual(
    factoryFiles,
    ["shared/define-scenario.js"],
    "Exactly one shared scenario factory is permitted; strategy-specific factories are forbidden.",
  )
  assert.deepEqual(
    missingSharedFactory,
    [],
    "Every per-case definition must use the shared defineScenario factory directly or through a shared scenario factory.",
  )
  assert.deepEqual(
    nonFactoryRecoverySellerScenarioModules,
    [],
    "Recovery Seller scenario support must not retain duplicate category scenario arrays; only shared factory modules may remain.",
  )
  assert.deepEqual(
    legacyFactoryNames,
    [],
    "Do not reintroduce defineRecoverySellerScenario or defineConservativeScenario.",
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

function extractRelativeImportSpecifiers({ source }) {
  return [...source.matchAll(/(?:from\s*|import\s*(?:\(\s*)?)["']([^"']+)["']/g)]
    .map((match) => match[1])
    .filter((specifier) => specifier.startsWith("."))
}

function isCanonicalScenarioImport({ filePath, specifier }) {
  const targetPath = resolve(dirname(filePath), specifier)
  const relativePath = relative(canonicalScenarioRoot, targetPath)
  return relativePath === "" ||
    (!relativePath.startsWith("..") && !isAbsolute(relativePath))
}

function hasStrategyOwnedScenarioContent({ source }) {
  return /defineScenario\s*\(/.test(source) ||
    /\b(?:RS|CON)-[A-Z0-9-]{3,}\b/.test(source) ||
    /recovery-seller|cg-conservative/i.test(source)
}

function findStrategyOwnedFiles({ sourceFiles }) {
  return sourceFiles.filter((filePath) => {
    const normalizedPath = filePath.split(String.fromCharCode(92)).join("/")
    const fileName = normalizedPath.slice(normalizedPath.lastIndexOf("/") + 1)
    const source = readFileSync(filePath, "utf8")
    return /^(?:rs|cg-conservative)-.*(?:adapter|catalog)/i.test(fileName) ||
      fileName === "scenario-worker-adapters.js" ||
      hasStrategyOwnedScenarioContent({
        source,
      })
  }).map((filePath) => relative(genericScenarioRunnerRoot, filePath).split(String.fromCharCode(92)).join("/"))
}

function findStrategyOwnedImports({ sourceFiles }) {
  return sourceFiles.filter((filePath) => {
    const source = readFileSync(filePath, "utf8")
    const importSpecifiers = extractRelativeImportSpecifiers({
      source,
    })
    return importSpecifiers.some((specifier) => isCanonicalScenarioImport({
      filePath,
      specifier,
    })) || hasStrategyOwnedScenarioContent({
      source,
    })
  }).map((filePath) => relative(genericScenarioRunnerRoot, filePath).split(String.fromCharCode(92)).join("/"))
}

test("generic scenario-runner infrastructure owns no strategy-specific adapters or catalogues", () => {
  const sourceFiles = collectJavaScriptFiles(genericScenarioRunnerRoot)
    .filter((filePath) => !filePath.endsWith(".test.js"))
  const strategyOwnedFiles = findStrategyOwnedFiles({
    sourceFiles,
  })
  const strategyOwnedImports = findStrategyOwnedImports({
    sourceFiles,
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
