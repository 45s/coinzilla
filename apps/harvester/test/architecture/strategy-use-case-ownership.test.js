import assert from "node:assert/strict"
import { access, readFile, readdir } from "node:fs/promises"
import path from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"

const harvesterRoot = fileURLToPath(new URL("../../", import.meta.url))
const sourceRoot = path.join(harvesterRoot, "src")
const strategyContexts = [
  {
    name: "coin-grabber-aggressive",
    root: path.join(sourceRoot, "strategies/coin-grabber/aggressive"),
  },
  {
    name: "coin-grabber-conservative",
    root: path.join(sourceRoot, "strategies/coin-grabber/conservative"),
  },
  {
    name: "legacy-position-reducer",
    root: path.join(sourceRoot, "strategies/legacy-position-reducer"),
  },
]

async function listDirectoryNames(directory) {
  try {
    const entries = await readdir(directory, { withFileTypes: true })
    return entries.map((entry) => entry.name).sort()
  } catch (error) {
    if (error?.code === "ENOENT") {
      return null
    }
    throw error
  }
}

async function listFilesRecursively(directory) {
  const entries = await readdir(directory, { withFileTypes: true })
  const nestedFiles = await Promise.all(
    entries.map(async (entry) => {
      const entryPath = path.join(directory, entry.name)
      if (entry.isDirectory()) {
        return listFilesRecursively(entryPath)
      }
      return entry.isFile() ? [entryPath] : []
    }),
  )
  return nestedFiles.flat()
}

test("strategy-owned domain and use-case modules do not remain in generic roots", async () => {
  const legacyDomainEntries = await listDirectoryNames(path.join(sourceRoot, "domain/strategies"))
  const legacyUseCaseEntries = await listDirectoryNames(path.join(sourceRoot, "use-cases/strategies"))
  assert.deepEqual(
    (legacyDomainEntries ?? []),
    [],
    "Strategy identity is owned by src/shared/domain; no strategy implementation or compatibility facade may remain in the generic domain root.",
  )
  assert.deepEqual(
    legacyUseCaseEntries ?? [],
    [],
    "Strategy application workflows and direct tests must be owned by src/strategies/<strategy>/use-cases, not a generic use-cases/strategies tree.",
  )
})

test("all three strategies own their relevant DDD layers under canonical bounded-context paths", async () => {
  const missingLayers = []
  for (const strategy of strategyContexts) {
    for (const layer of ["domain", "use-cases", "bootstrap"]) {
      const entries = await listDirectoryNames(path.join(strategy.root, layer))
      if (entries === null || entries.length === 0) {
        missingLayers.push(`${strategy.name}/${layer}`)
      }
    }
    try {
      await access(path.join(strategy.root, "index.js"))
    } catch {
      missingLayers.push(`${strategy.name}/index.js`)
    }
  }
  assert.deepEqual(
    missingLayers,
    [],
    "Each strategy must own its relevant domain, use-case, and bootstrap implementation under src/strategies/<strategy>/ and expose one public index.js.",
  )
})

test("every production module in a strategy use-case folder has a colocated direct test", async () => {
  const missingTests = []
  for (const strategy of strategyContexts) {
    const directory = path.join(strategy.root, "use-cases")
    const entries = await listDirectoryNames(directory)
    if (entries === null) {
      missingTests.push(`${strategy.name}/use-cases (missing bounded-context layer)`)
      continue
    }
    for (const entry of entries) {
      if (!entry.endsWith(".js") || entry.endsWith(".test.js")) {
        continue
      }
      try {
        await access(path.join(directory, entry.replace(/\.js$/, ".test.js")))
      } catch {
        missingTests.push(path.relative(harvesterRoot, path.join(directory, entry.replace(/\.js$/, ".test.js"))).replaceAll("\\", "/"))
      }
    }
  }
  assert.deepEqual(
    missingTests.sort(),
    [],
    "Every strategy use-case production module must have a directly colocated .test.js; missing strategy layers are incomplete, not silently skipped.",
  )
})

const redundantPrefixByStrategy = new Map([
  ["coin-grabber-aggressive", /(?:^|-)aggressive-/],
  ["coin-grabber-conservative", /(?:^|-)conservative-/],
  ["legacy-position-reducer", /(?:^|-)legacy-position-reducer-|(?:^|-)recovery-seller-/],
])

test("strategy filename matcher catches identity after action prefixes", () => {
  const examples = [
    ["coin-grabber-aggressive", "resolve-aggressive-mode.js"],
    ["coin-grabber-aggressive", "create-aggressive-shutdown-participant.js"],
    ["coin-grabber-conservative", "create-conservative-shutdown-participant.js"],
    ["legacy-position-reducer", "create-legacy-position-reducer-accounting-error.js"],
    ["legacy-position-reducer", "resolve-recovery-seller-mode.js"],
  ]
  for (const [strategyName, filename] of examples) {
    assert.equal(
      redundantPrefixByStrategy.get(strategyName).test(filename),
      true,
      `The ${strategyName} filename matcher must reject ${filename}.`,
    )
  }
})

test("strategy-owned filenames rely on their bounded-context folder for strategy identity", async () => {
  const redundantNames = []
  for (const strategy of strategyContexts) {
    const files = await listFilesRecursively(strategy.root)
    for (const file of files) {
      const filename = path.basename(file)
      if (filename.endsWith(".js") && redundantPrefixByStrategy.get(strategy.name).test(filename)) {
        redundantNames.push(path.relative(harvesterRoot, file).replaceAll("\\", "/"))
      }
    }
  }
  assert.deepEqual(
    redundantNames.sort(),
    [],
    "Every strategy folder supplies its identity; domain, use-case, bootstrap and infrastructure filenames must describe responsibility without repeating the strategy name.",
  )
})
test("shared Portfolio workflow delegates strategy capabilities without owning strategy implementation", async () => {
  const source = await readFile(path.join(sourceRoot, "use-cases/create-portfolio-workflow.js"), "utf8")
  assert.equal(
    /strategies\/coin-grabber-(?:aggressive|conservative)\//.test(source),
    false,
    "The shared account Portfolio workflow must not import a strategy-private module.",
  )
  assert.doesNotMatch(
    source,
    /Aggressive|Conservative/,
    "Strategy-specific accounting, recovery, grid and inventory behavior must be implemented by strategy-owned capabilities.",
  )
  assert.match(source, /createPortfolioCapabilities/, "The shared workflow must receive strategy-specific capabilities through composition.")
})


test("shared order-event orchestration delegates strategy policy through public adapters", async () => {
  const source = await readFile(path.join(sourceRoot, "use-cases/order-event-workflow.js"), "utf8")
  assert.doesNotMatch(
    source,
    /\bStrategyId\b|isLegacyPositionReducerStrategyId|resolveAggressiveFillAccounting|reconcileAggressiveGrid(?:Buy|Sell)TerminalOrder|reconcileLegacyPositionReducerTerminalSell|stageLegacyPositionReducerSellExecutionFill/,
    "The shared order-event workflow must not identify strategies or implement Conservative, Aggressive, or LPR fill/reconciliation policy.",
  )
  assert.match(
    source,
    /strategyOrderEventAdapters/,
    "The shared workflow must dispatch through an injected strategy-neutral adapter registry.",
  )
})

test("Conservative recovery and pause invariants remain inside the owning bounded context", async () => {
  const ownedGuard = path.join(
    sourceRoot,
    "strategies/coin-grabber/conservative/domain/assert-terminal-recovery-sell-order.js",
  )
  const genericGuard = path.join(sourceRoot, "domain/orders/assert-terminal-recovery-sell-order.js")
  const ownedPauseError = path.join(
    sourceRoot,
    "strategies/coin-grabber/conservative/use-cases/errors/strategy-safety-pause-incomplete-error.js",
  )
  const genericPauseError = path.join(sourceRoot, "use-cases/errors/strategy-safety-pause-incomplete-error.js")
  const ownedRecoveryValidator = path.join(
    sourceRoot,
    "strategies/coin-grabber/conservative/infrastructure/validate-recovery-cycle-facts.js",
  )
  const genericRecoveryValidator = path.join(
    sourceRoot,
    "infrastructure/operational-state/helpers/validate-operational-state-recovery-facts.js",
  )

  await access(ownedGuard)
  await access(ownedPauseError)
  await access(ownedRecoveryValidator)
  await assert.rejects(access(genericGuard), { code: "ENOENT" })
  await assert.rejects(access(genericPauseError), { code: "ENOENT" })
  await assert.rejects(access(genericRecoveryValidator), { code: "ENOENT" })

  const sharedFactValidation = await readFile(
    path.join(sourceRoot, "infrastructure/operational-state/fact-validation.js"),
    "utf8",
  )
  assert.doesNotMatch(
    sharedFactValidation,
    /validateConservativeRecoveryCycle|validateRecoveryCycleCompletedFact|validateRecoveryCycleNotCompletedFact/,
    "Generic Operational State validation must delegate Conservative recovery facts through strategy composition.",
  )

  const strategyFactValidators = await readFile(
    path.join(sourceRoot, "shared/bootstrap/create-harvester-strategy-fact-validators.js"),
    "utf8",
  )
  assert.match(
    strategyFactValidators,
    /strategies\/coin-grabber\/conservative\/index\.js/,
    "The strategy fact registry must depend on the Conservative public API, not private implementation paths.",
  )

  const balanceContext = await readFile(
    path.join(sourceRoot, "use-cases/strategy-account-balance-context.js"),
    "utf8",
  )
  assert.doesNotMatch(
    balanceContext,
    /StrategyId\.COIN_GRABBER/,
    "Shared portfolio balance context must not default to one strategy identity.",
  )
  assert.match(balanceContext, /const\s+\{\s*strategyId\s*\}\s*=\s*dependencies/, "Shared balance context must require caller-supplied strategy ownership.")
})


test("shared order-status dispatch never falls through after strategy ownership is resolved", async () => {
  const source = await readFile(path.join(sourceRoot, "use-cases/create-user-data-event-transition.js"), "utf8")
  const ownedDispatch = source.match(/if \(ownership\?\.strategyId\)[\s\S]*?\n  const handlers = \[/)
  assert.ok(ownedDispatch, "Strategy-owned order status must have an explicit dispatch branch before shared lifecycle handlers.")
  assert.match(
    ownedDispatch[0],
    /strategyAdapter !== dependencies\.defaultOrderEventAdapter/,
    "Only the explicitly designated default strategy adapter may use the shared Conservative lifecycle.",
  )
  assert.match(
    ownedDispatch[0],
    /return\s+await\s+strategyAdapter\.handleOrderStatus\(/,
    "Non-default strategy-owned events must return through their owning adapter, including an explicit no-op result.",
  )
  assert.match(
    ownedDispatch[0],
    /return null/,
    "A strategy adapter without an order-status capability must terminate dispatch rather than enter Conservative lifecycle handlers.",
  )
})


test("shared strategy decision executor delegates strategy-specific diagnostics through a capability", async () => {
  const source = await readFile(path.join(sourceRoot, "use-cases/execute-strategy-decision.js"), "utf8")
  assert.doesNotMatch(
    source,
    /legacy-position-reducer|debugLprSellOrder|LPR_ORDER_TRACE|findLegacyPositionReducerSellAction/,
    "The shared decision executor must not inspect or trace a concrete strategy; strategy-owned diagnostics are injected as a capability.",
  )
})
