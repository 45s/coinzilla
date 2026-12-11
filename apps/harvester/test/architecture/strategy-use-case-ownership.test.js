import assert from "node:assert/strict"
import { access, readFile, readdir } from "node:fs/promises"
import path from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"

const harvesterRoot = fileURLToPath(new URL("../../", import.meta.url))
const useCasesRoot = path.join(harvesterRoot, "src/use-cases")
const strategyFolders = [
  "coin-grabber-aggressive",
  "coin-grabber-conservative",
  "recovery-seller",
]
const strategyOwnedRootFilePattern = /^(?:create|submit|update|record|resolve)-(?:aggressive|recovery-seller)-|^recovery-seller-order-callbacks/
const strategyOwnedRootFileNames = new Set([
  "create-stop-workflow.js",
  "submit-grid-buy-plans.js",
  "submit-grid-sell-plans.js",
  "update-trading-accounting.js",
  "create-accounting-workflow.js",
  "create-action-authorizer.js",
  "create-order-submitter.js",
  "create-runtime-evaluator.js",
  "create-transition-evaluator.js",
  "record-mixed-sell-reconciled.js",
  "order-callbacks.js",
  "resolve-stop.js",
  "evaluate-transition-for-market.js",
])

test("strategy-owned use cases live in their explicit strategy bounded contexts", async () => {
  const rootEntries = await readdir(useCasesRoot, { withFileTypes: true })
  const misplacedFiles = rootEntries
    .filter((entry) => entry.isFile() && entry.name.endsWith(".js"))
    .map((entry) => entry.name)
    .filter((fileName) => strategyOwnedRootFilePattern.test(fileName) || strategyOwnedRootFileNames.has(fileName.replace(/\.test\.js$/, ".js")))
    .sort()

  assert.deepEqual(
    misplacedFiles,
    [],
    "Strategy-owned application workflows must not remain at the generic use-case root; move implementations and their direct tests into the canonical strategy bounded contexts while keeping shared workflows strategy-neutral.",
  )

  for (const strategyFolder of strategyFolders) {
    const strategyPath = path.join(useCasesRoot, "strategies", strategyFolder)
    await assert.doesNotReject(
      () => access(strategyPath),
      `The canonical strategy application boundary ${strategyFolder} must exist under src/use-cases/strategies/.`,
    )
  }
})

test("every production module in a strategy use-case folder has a colocated direct test", async () => {
  const missingTests = []

  for (const strategyFolder of strategyFolders) {
    const strategyPath = path.join(useCasesRoot, "strategies", strategyFolder)
    const entries = await readdir(strategyPath, { withFileTypes: true })

    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".js") || entry.name.endsWith(".test.js")) {
        continue
      }
      const testPath = path.join(strategyPath, entry.name.replace(/\.js$/, ".test.js"))
      try {
        await access(testPath)
      } catch {
        missingTests.push(path.relative(harvesterRoot, testPath).replaceAll("\\", "/"))
      }
    }
  }

  assert.deepEqual(
    missingTests.sort(),
    [],
    "Every production module in a strategy use-case bounded context must have a directly colocated .test.js proving its contract; add the missing direct test instead of relying only on distant composition coverage.",
  )
})

test("strategy-owned filenames rely on their bounded-context folder for strategy identity", async () => {
  const redundantStrategyNameByFolder = new Map([
    ["coin-grabber-aggressive", /aggressive/],
    ["coin-grabber-conservative", /conservative/],
    ["recovery-seller", /recovery-seller/],
  ])
  const redundantNames = []

  for (const [strategyFolder, redundantNamePattern] of redundantStrategyNameByFolder) {
    const strategyPath = path.join(useCasesRoot, "strategies", strategyFolder)
    const entries = await readdir(strategyPath, { withFileTypes: true })

    for (const entry of entries) {
      if (entry.isFile() && redundantNamePattern.test(entry.name)) {
        redundantNames.push(path.relative(harvesterRoot, path.join(strategyPath, entry.name)).replaceAll("\\", "/"))
      }
    }
  }

  assert.deepEqual(
    redundantNames.sort(),
    [],
    "The strategy folder already supplies strategy identity; filenames must describe module responsibility without repeating the strategy name.",
  )
})


test("shared Portfolio workflow delegates strategy capabilities without owning Aggressive implementation", async () => {
  const source = await readFile(
    path.join(useCasesRoot, "create-portfolio-workflow.js"),
    "utf8",
  )

  assert.doesNotMatch(
    source,
    /strategies\\/coin-grabber-aggressive\\//,
    "The shared account Portfolio workflow must not import a strategy-private module.",
  )
  assert.doesNotMatch(
    source,
    /\\b(?:get|update|reconcile|transition)Aggressive(?:Grid|Trading|Inventory)/,
    "Aggressive grid and inventory behavior must be implemented by its strategy-owned capability.",
  )
  assert.match(
    source,
    /createPortfolioCapabilities/,
    "The shared workflow must receive strategy-specific capabilities through composition.",
  )
})
