import assert from "node:assert/strict"
import { readFile, readdir } from "node:fs/promises"
import path from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"

import { findDddLayerDependencyViolations, findStrategyBoundaryViolations } from "../../../../scripts/ddd-layer-boundaries.js"
import { extractModuleImports } from "../../../../scripts/module-import-analysis.js"

const repositoryRoot = fileURLToPath(new URL("../../../../", import.meta.url))
const harvesterRoot = path.join(repositoryRoot, "apps/harvester")
const sourceRoot = path.join(harvesterRoot, "src")
const layerRoots = {
  domain: ["src/domain", "src/ledger/domain", "src/operational-state/domain", "src/shared/domain", "src/youtube-manager/domain", "src/strategies/coin-grabber/aggressive/domain", "src/strategies/coin-grabber/conservative/domain", "src/strategies/legacy-position-reducer/domain", "src/strategies/spot-grid/domain"],
  application: ["src/journal/application", "src/operational-state/application", "src/application", "src/persistence/application", "src/ledger/application", "src/shared/application", "src/youtube-manager/application", "src/strategies/coin-grabber/aggressive/application", "src/strategies/coin-grabber/conservative/application", "src/strategies/legacy-position-reducer/application"],
  useCases: ["src/operational-state/use-cases", "src/use-cases", "src/ledger/use-cases", "src/shared/use-cases", "src/trading-console/use-cases", "src/strategies/coin-grabber/aggressive/use-cases", "src/strategies/coin-grabber/conservative/use-cases", "src/strategies/legacy-position-reducer/use-cases", "src/strategies/spot-grid/use-cases"],
  infrastructure: ["src/journal/infrastructure", "src/operational-state/infrastructure", "src/infrastructure", "src/persistence/infrastructure", "src/ledger/infrastructure", "src/shared/infrastructure", "src/trading-console/infrastructure", "src/youtube-manager/infrastructure", "src/strategies/coin-grabber/aggressive/infrastructure", "src/strategies/coin-grabber/conservative/infrastructure", "src/strategies/legacy-position-reducer/infrastructure", "src/strategies/spot-grid/infrastructure"],
  bootstrap: ["src/bootstrap", "src/shared/bootstrap", "src/trading-console/bootstrap", "src/youtube-manager/bootstrap", "src/strategies/coin-grabber/aggressive/bootstrap", "src/strategies/coin-grabber/conservative/bootstrap", "src/strategies/legacy-position-reducer/bootstrap", "src/strategies/spot-grid/bootstrap"],
}
const forbiddenExternalPackages = [
  "@coinzilla/brokers",
  "@binance/connector",
  "binance-api-node",
  "ccxt",
  "bitunix-sdk",
  "react",
  "react-dom",
  "@angular",
  "vue",
  "svelte",
  "express",
  "fastify",
  "@nestjs",
]
const forbiddenImportSpecifiers = {
  domain: forbiddenExternalPackages,
  application: forbiddenExternalPackages,
  useCases: forbiddenExternalPackages,
}
const forbiddenDependencies = {
  domain: ["application", "useCases", "infrastructure", "bootstrap"],
  application: ["infrastructure", "bootstrap"],
  useCases: ["infrastructure", "bootstrap"],
  infrastructure: ["bootstrap"],
}

async function collectProductionModules({ directory, relativeDirectory = "" }) {
  const entries = await readdir(directory, { withFileTypes: true })
  const modules = []

  for (const entry of entries) {
    const relativePath = path.posix.join(relativeDirectory, entry.name)
    const absolutePath = path.join(directory, entry.name)

    if (entry.isDirectory()) {
      modules.push(...await collectProductionModules({
        directory: absolutePath,
        relativeDirectory: relativePath,
      }))
    } else if (
      entry.isFile() &&
      entry.name.endsWith(".js") &&
      !entry.name.endsWith(".test.js") &&
      !entry.name.endsWith(".integration.js")
    ) {
      modules.push({
        file: path.posix.join("apps/harvester/src", relativePath),
        source: await readFile(absolutePath, "utf8"),
      })
    }
  }

  return modules
}

test("Harvester production dependencies follow inward DDD layer direction", async () => {
  const modules = await collectProductionModules({ directory: sourceRoot })
  const violations = findDddLayerDependencyViolations({
    modules,
    layerRoots,
    forbiddenDependencies,
    forbiddenImportSpecifiers,
  })

  assert.deepEqual(
    violations,
    [],
    [
      "Harvester production dependencies must point inward:",
      "domain -> domain; application/use-cases -> domain and application ports; infrastructure -> inward contracts; bootstrap -> all layers.",
      "Resolve violations by moving the contract inward or injecting a port; do not add allowlist exceptions.",
      JSON.stringify(violations, null, 2),
    ].join("\n"),
  )
})




function findSharedStrategyImportViolations({ module }) {
  const violations = []
  for (const { specifier } of extractModuleImports(module)) {
    if (/\/strategies\//.test(specifier)) {
      violations.push({ file: module.file,
specifier })
    }
  }
  return violations
}

test("shared modules never import strategy implementations", async () => {
  const modules = await collectProductionModules({ directory: sourceRoot })
  const violations = []
  for (const module of modules) {
    if (!module.file.startsWith("apps/harvester/src/shared/")) {
      continue
    }
    violations.push(...findSharedStrategyImportViolations({ module }))
  }

  assert.deepEqual(
    violations,
    [],
    "Strategy implementations may be composed only at the root bootstrap boundary, never from shared modules.",
  )
})
function findSharedBootstrapImportViolations({ module }) {
  const violations = []
  for (const { specifier, kind } of extractModuleImports(module)) {
    if (specifier.includes("/bootstrap/")) {
      violations.push({
        file: module.file,
        specifier,
        kind,
      })
    }
  }
  return violations
}

test("shared modules never depend on bootstrap composition", async () => {
  const modules = await collectProductionModules({ directory: sourceRoot })
  const violations = []
  for (const module of modules) {
    if (!module.file.startsWith("apps/harvester/src/shared/")) {
      continue
    }
    violations.push(...findSharedBootstrapImportViolations({ module }))
  }

  assert.deepEqual(
    violations,
    [],
    "Shared contracts and primitives must remain inward-facing and independent of bootstrap composition.",
  )
})

function findRootBootstrapStrategyImportViolations({ module }) {
  const violations = []
  for (const { specifier, kind } of extractModuleImports(module)) {
    if (/strategies\/(?:coin-grabber|legacy-position-reducer|spot-grid)\//.test(specifier) && !specifier.endsWith("/index.js")) {
      violations.push({ file: module.file,
specifier,
kind })
    }
  }
  return violations
}

test("root bootstrap composes strategies only through public entrypoints", async () => {
  const modules = await collectProductionModules({ directory: sourceRoot })
  const violations = []
  for (const module of modules) {
    if (!module.file.startsWith("apps/harvester/src/bootstrap/")) {
      continue
    }
    violations.push(...findRootBootstrapStrategyImportViolations({ module }))
  }

  assert.deepEqual(
    violations,
    [],
    "Root bootstrap may wire strategy capabilities only through each strategy's public index.js.",
  )
})

test("Journal and Operational State contain no concrete strategy policy", async () => {
  const modules = await collectProductionModules({ directory: sourceRoot })
  const concreteStrategyPolicy = /\bStrategyId\b|LegacyPositionReducer|Conservative|Aggressive|LEGACY_POSITION_REDUCER|RECOVERY_SELLER|COIN_GRABBER|CLASSIC_SPOT_GRID|ClassicSpotGrid|classicSpotGrid|TRAILING_BUY_REPRICE|BUY_FILLED_RECALCULATE_RECOVERY_SELL|recoveryLedgers|trailingBuySequenceBySymbol|replacementIntents|completedCycleSequenceBySymbol/
  const violations = []
  for (const module of modules) {
    const isJournal = module.file.startsWith("apps/harvester/src/journal/")
    const isOperationalState = module.file.startsWith("apps/harvester/src/operational-state/")
    if ((isJournal || isOperationalState) && concreteStrategyPolicy.test(module.source)) {
      violations.push(module.file)
    }
  }

  assert.deepEqual(
    violations,
    [],
    "Journal and Operational State must persist and coordinate strategy-owned facts only through neutral contracts; strategy policy belongs to its owner.",
  )
})

test("Journal and Operational State communicate only through Journal application contracts", async () => {
  const modules = await collectProductionModules({ directory: sourceRoot })
  const violations = []

  for (const module of modules) {
    const isJournal = module.file.startsWith("apps/harvester/src/journal/")
    const isOperationalState = module.file.startsWith("apps/harvester/src/operational-state/")
    if (!isJournal && !isOperationalState) {
      continue
    }

    for (const { specifier } of extractModuleImports(module)) {
      if (isJournal && /operational-state/.test(specifier)) {
        violations.push({
          file: module.file,
          specifier,
          reason: "Journal must not depend on Operational State",
        })
      }
      if (isOperationalState && /journal/.test(specifier) &&
          !specifier.endsWith("/journal/application/index.js")) {
        violations.push({
          file: module.file,
          specifier,
          reason: "Operational State may consume only the Journal application contract",
        })
      }
    }
  }

  assert.deepEqual(violations, [])
})

test("generic Harvester domain modules do not import or enumerate concrete strategy identities", async () => {
  const modules = await collectProductionModules({ directory: sourceRoot })
  const violations = modules
    .filter(({ file }) => file.startsWith("apps/harvester/src/domain/"))
    .filter(({ source }) => /\bStrategyId\b/.test(source))
    .map(({ file }) => file)
    .sort()

  assert.deepEqual(
    violations,
    [],
    [
      "The generic Harvester domain must model strategy ownership as data, not depend on or enumerate concrete strategies.",
      "Move external configuration validation to the configuration boundary and make account-wide domain services iterate strategy-owned aggregates generically.",
      JSON.stringify(violations, null, 2),
    ].join("\n"),
  )
})

test("generic Harvester use cases do not own concrete strategy policy or lifecycle facts", async () => {
  const modules = await collectProductionModules({ directory: sourceRoot })
  const concreteStrategyPolicy = /\bStrategyId\b|LEGACY_POSITION_REDUCER_STOP_(?:PRODUCER|REASON)|HISTORICAL_RECOVERY_SELLER_STOP_|RECOVERY_SELLER_UNEXPECTED_CONDITION|CLASSIC_SPOT_GRID|ClassicSpotGrid|classicSpotGrid/
  const violations = modules
    .filter(({ file }) => file.startsWith("apps/harvester/src/use-cases/"))
    .filter(({ source }) => concreteStrategyPolicy.test(source))
    .map(({ file }) => file)
    .sort()

  assert.deepEqual(
    violations,
    [],
    [
      "Generic Harvester use cases must receive strategy-owned predicates and blocker policies through explicit capabilities.",
      "Move strategy-specific market-order routing and LPR STOP fact interpretation into the owning bounded context.",
      JSON.stringify(violations, null, 2),
    ].join("\n"),
  )
})

test("generic Harvester application workflows do not branch on concrete strategy identities", async () => {
  const modules = await collectProductionModules({ directory: sourceRoot })
  const violations = modules
    .filter(({ file }) => file.startsWith("apps/harvester/src/application/"))
    .filter(({ source }) => /\bStrategyId\b|isLegacyPositionReducerStrategyId|LEGACY_POSITION_REDUCER|RECOVERY_SELLER|COIN_GRABBER|CLASSIC_SPOT_GRID|ClassicSpotGrid|classicSpotGrid/.test(source))
    .map(({ file }) => file)
    .sort()

  assert.deepEqual(
    violations,
    [],
    [
      "Generic application workflows must normalize strategy identity as data and receive strategy policy through explicit capabilities.",
      JSON.stringify(violations, null, 2),
    ].join("\n"),
  )
})

test("shared Harvester application modules do not import concrete strategy policy", async () => {
  const modules = await collectProductionModules({ directory: sourceRoot })
  const violations = modules
    .filter(({ file }) => file.startsWith("apps/harvester/src/shared/application/"))
    .filter(({ source }) => /\bStrategyId\b|isLegacyPositionReducerStrategyId|LEGACY_POSITION_REDUCER|RECOVERY_SELLER|COIN_GRABBER|CLASSIC_SPOT_GRID|ClassicSpotGrid|classicSpotGrid/.test(source))
    .map(({ file }) => file)
    .sort()

  assert.deepEqual(
    violations,
    [],
    [
      "Shared application workflows must receive concrete strategy decisions and state initialization through explicit capabilities.",
      "Strategy IDs may be normalized as data, but shared application code must not branch on a concrete strategy or own its state markers.",
      JSON.stringify(violations, null, 2),
    ].join("\n"),
  )
})

test("generic Harvester infrastructure delegates strategy facts and configuration to owners", async () => {
  const sources = await collectProductionModules({ directory: sourceRoot })
  const genericInfrastructurePolicy = /\bStrategyId\b|isLegacyPositionReducerStrategyId|LEGACY_POSITION_REDUCER|RECOVERY_SELLER|COIN_GRABBER/
  const violations = sources
    .filter(({ file }) => file.startsWith("apps/harvester/src/infrastructure/"))
    .filter(({ source }) => genericInfrastructurePolicy.test(source))
  assert.deepEqual(
    violations.map(({ file }) => file),
    [],
    [
      "Generic infrastructure must validate and project strategy-owned facts through injected strategy contracts.",
      "Configuration schemas, STOP ownership, recovery-cycle facts, and strategy lifecycle projections belong to their owning strategy contexts.",
    ].join("\n"),
  )
})

test("shared recovery cancellation orchestration does not mutate Conservative lifecycle state", async () => {
  const sources = await collectProductionModules({ directory: sourceRoot })
  const coordinator = sources.find(({ file }) =>
    file === "apps/harvester/src/shared/application/create-recovery-sell-cancellation-workflow.js"
  )
  assert.ok(coordinator, "shared Recovery SELL cancellation coordinator must remain discoverable")
  assert.doesNotMatch(
    coordinator.source,
    /context\.pairs\[|completedRecoverySellSymbols|completedRecoverySellOrdersBySymbol|trailingBuy|replacementIntents|sellExecutionTotals|keepQuantity|minProfit/,
    "Conservative recovery-cycle completion and state mutation must be injected from the Conservative bounded context.",
  )
})

test("Harvester strategies and shared modules enforce strategy-first DDD isolation", async () => {
  const modules = await collectProductionModules({ directory: sourceRoot })
  const violations = findStrategyBoundaryViolations({
    modules,
    sourceRoot: "apps/harvester/src",
  })

  assert.deepEqual(
    violations,
    [],
    [
      "Harvester strategy implementations must be isolated bounded contexts:",
      "- Coin Grabber Aggressive and Conservative and Legacy Position Reducer may not import one another's internals.",
      "- Shared modules may not depend on strategy implementations.",
      "- Composition roots may import a strategy only through its public index.js.",
      "- Each strategy and shared DDD context must follow inward layer dependency direction.",
      "Resolve violations by moving the capability to its true owner or exposing a minimal public contract; do not add exceptions.",
      JSON.stringify(violations, null, 2),
    ].join("\n"),
  )
})


async function listDirectoryNames(directory) {
  try {
    const entries = await readdir(directory, { withFileTypes: true })
    return entries.map((entry) => entry.name).sort()
  } catch (error) {
    if (error?.code === "ENOENT") {
      return []
    }
    throw error
  }
}

test("strategy-owned domain and use-case modules do not remain in generic roots", async () => {
  const legacyDomainStrategyEntries = await listDirectoryNames(
    path.join(sourceRoot, "domain/strategies"),
  )
  const legacyUseCaseStrategyEntries = await listDirectoryNames(
    path.join(sourceRoot, "use-cases/strategies"),
  )

  assert.deepEqual(
    legacyDomainStrategyEntries.filter((name) => name !== "strategy-ids.js" &&
      name !== "strategy-ids.test.js"),
    [],
    "Strategy domain implementations must be owned by src/strategies/<strategy>/domain; only the documented shared-identity compatibility facade may remain.",
  )
  assert.deepEqual(
    legacyUseCaseStrategyEntries,
    [],
    "Strategy application workflows and their direct tests must be owned by src/strategies/<strategy>/use-cases, not a generic use-cases/strategies tree.",
  )
})


test("strategy contexts do not import private Operational State infrastructure", async () => {
  const strategyRoots = [
    "strategies/coin-grabber/aggressive",
    "strategies/coin-grabber/conservative",
    "strategies/legacy-position-reducer",
  ]
  const strategyModules = (await Promise.all(strategyRoots.map((relativeRoot) =>
    collectProductionModules({ directory: path.join(sourceRoot, relativeRoot) }),
  ))).flat()
  const violations = strategyModules
    .filter(({ source }) => /from ["'][^"']*\/operational-state\/(?:domain|infrastructure)\//.test(source))
    .map(({ file }) => file)
    .sort()
  assert.deepEqual(
    violations,
    [],
    "Strategy-owned fact validation must use the public Operational State application contract, never private Operational State domain or infrastructure modules.",
  )
})

test("Journal application owns generic replay contracts, not strategy-specific replay policy", async () => {
  const modules = await collectProductionModules({ directory: sourceRoot })
  const journalApplication = modules.filter(({ file }) =>
    file.startsWith("apps/harvester/src/journal/application/")
  )
  const strategyPolicy = /assertLegacyPositionReducerJournalReplayDeferred|createLegacyPositionReducerOrderOwnership|CLASSIC_SPOT_GRID|ClassicSpotGrid|classicSpotGrid|TRAILING_BUY_REPRICE|BUY_FILLED_RECALCULATE_RECOVERY_SELL|LEGACY_POSITION_REDUCER|legacyPositionReducerBuyExecutionByCycle|recoveryLedgers|trailingBuySequenceBySymbol|completedCycleSequenceBySymbol|replacementIntents|trailingBuyRepriceIntents|recoveryManagedPausedMarkets|recoveryManagedCancellationClientOrderIds|realizedNetProfit|activeQuantity|keepQuantity|minProfit|sellOrderClientId|sellOrderBrokerOrderId|CONTINUE_SELL_THROUGH|recoveryCycleEvaluations|recoveryCycles|FullyFilledSellOutcomesResolved/
  const violations = journalApplication
    .filter(({ source }) => strategyPolicy.test(source))
    .map(({ file }) => file)
    .sort()
  const directStrategyImports = journalApplication
    .filter(({ source }) => /from ["'][^"']*\/strategies\//.test(source))
    .map(({ file }) => file)
    .sort()
  assert.deepEqual(
    directStrategyImports,
    [],
    "Journal application must consume injected capabilities and must not import strategy implementations.",
  )

  assert.deepEqual(
    violations,
    [],
    [
      "Journal application must orchestrate generic replay and restoration contracts without interpreting Legacy Position Reducer policy.",
      "Strategy-owned replay deferrals, order ownership and cancellation classification belong in the strategy bounded context and are injected through generic capabilities.",
      JSON.stringify(violations, null, 2),
    ].join("\\n"),
  )
})

test("shared Journal replay bootstrap composes strategy adapters without owning legacy strategy inference", async () => {
  const modules = await collectProductionModules({ directory: sourceRoot })
  const adapter = modules.find(({ file }) =>
    file === "apps/harvester/src/bootstrap/create-harvester-journal-replay-adapters.js"
  )
  assert.ok(adapter, "Journal replay composition must remain discoverable")
  assert.doesNotMatch(
    adapter.source,
    /GRID_BUY|GRID_SELL|CLASSIC_SPOT_GRID|ClassicSpotGrid|CONSERVATIVE_BUY|CONSERVATIVE_SELL|RECOVERY_BUY|RECOVERY_SELL|strategyIdByLegacyMode|resolveLegacyJournalStrategyIdFromPurpose/,
    "Legacy purpose and mode interpretation must be implemented by strategy-owned replay capabilities, not strategy-neutral shared code.",
  )
  const strategyImports = [...adapter.source.matchAll(/from ["']([^"']*\/strategies\/[^"']+)["']/g)]
    .map(([, importPath]) => importPath)
  assert.deepEqual(
    strategyImports.filter((importPath) => !importPath.endsWith("/index.js")),
    [],
    "The Journal replay composition root may depend only on strategy public entrypoints.",
  )
})


async function collectOperationalStateFilePaths(directory) {
  const entries = await readdir(directory, { withFileTypes: true })
  const nestedPaths = await Promise.all(
    entries.map(async (entry) => {
      const entryPath = path.join(directory, entry.name)
      if (entry.isDirectory()) {
        return collectOperationalStateFilePaths(entryPath)
      }
      return entry.isFile() && entry.name.endsWith(".js") ? [entryPath] : []
    }),
  )
  return nestedPaths.flat()
}

test("Operational State filenames rely on their bounded-context folder for context identity", async () => {
  const directory = path.join(sourceRoot, "operational-state")
  const files = await collectOperationalStateFilePaths(directory)
  const redundantNames = files
    .filter((file) => /^(?:operational-state(?:-|\.)|validate-operational-state-|map-operational-state-|project-harvester-operational-state-|create-file-operational-state-|initialize-operational-state-|reconcile-harvester-operational-state-)/.test(path.basename(file)))
    .map((file) => path.relative(harvesterRoot, file).replaceAll("\\", "/"))
    .sort()

  assert.deepEqual(
    redundantNames,
    [],
    "Operational State's bounded-context folder supplies its identity; internal module and test filenames must describe their responsibility without repeating the context name.",
  )
})


test("Operational State process-bootstrap filenames rely on their parent folder for context identity", async () => {
  const directory = path.join(sourceRoot, "bootstrap/operational-state")
  const files = await collectOperationalStateFilePaths(directory)
  const redundantNames = files
    .filter((file) => /^(?:operational-state(?:-|\.)|harvester-operational-state-|prepare-process-operational-state-)/.test(path.basename(file)))
    .map((file) => path.relative(harvesterRoot, file).replaceAll("\\", "/"))
    .sort()

  assert.deepEqual(
    redundantNames,
    [],
    "The Operational State process-bootstrap folder supplies its context identity; startup and process-store modules must use responsibility-based filenames.",
  )
})


test("Operational State follows its documented bounded-context and process-composition layout", async () => {
  const contextDirectory = path.join(sourceRoot, "operational-state")
  const contextEntries = await readdir(contextDirectory, { withFileTypes: true })
  const contextLayers = contextEntries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()

  assert.ok(
    ["application", "infrastructure", "use-cases"].every((layer) => contextLayers.includes(layer)),
    "Operational State keeps its documented application, infrastructure and use-case responsibility layers.",
  )
  assert.equal(
    contextLayers.includes("bootstrap"),
    false,
    "Process composition belongs in root src/bootstrap/operational-state, not inside the Operational State bounded-context implementation.",
  )

  const processBootstrapDirectory = path.join(sourceRoot, "bootstrap/operational-state")
  const processBootstrapEntries = await readdir(processBootstrapDirectory)
  assert.ok(
    processBootstrapEntries.includes("startup.js") &&
      processBootstrapEntries.includes("prepare-process-store.js"),
    "Process-wide Operational State composition stays under src/bootstrap/operational-state as required by Harvester AGENTS.md.",
  )
})


test("Operational State process composition is grouped under its bootstrap bounded context", async () => {
  const bootstrapDirectory = path.join(sourceRoot, "bootstrap")
  const contextDirectory = path.join(bootstrapDirectory, "operational-state")
  const rootFiles = await readdir(bootstrapDirectory)
  const contextFiles = await readdir(contextDirectory)

  assert.ok(
    contextFiles.includes("callbacks.js") && contextFiles.includes("create-projectors.js"),
    "Operational State-specific callbacks and strategy-projector composition belong under src/bootstrap/operational-state.",
  )
  assert.equal(
    rootFiles.includes("harvester-operational-state-callbacks.js") ||
      rootFiles.includes("create-harvester-operational-state-projectors.js"),
    false,
    "Context-specific Operational State composition must not be scattered across the generic bootstrap root.",
  )
})


test("Operational State canonical serialization is implemented inside its owning bounded context", async () => {
  const sharedInfrastructureFiles = await listDirectoryNames(
    path.join(sourceRoot, "shared/infrastructure"),
  )
  const operationalStateCanonicalPath = path.join(
    sourceRoot,
    "operational-state/infrastructure/canonical.js",
  )
  const operationalStateCanonicalSource = await readFile(operationalStateCanonicalPath, "utf8")

  assert.equal(
    sharedInfrastructureFiles.includes("durable-fact-canonical.js"),
    false,
    "Shared infrastructure must not contain the mixed Operational State canonicalization implementation.",
  )
  assert.match(
    operationalStateCanonicalSource,
    /export function canonicalizeOperationalStateValue/,
    "Operational State canonical JSON normalization must be implemented by its owning infrastructure context.",
  )
  assert.match(
    operationalStateCanonicalSource,
    /export function canonicalStringifyOperationalStateValue/,
    "Operational State canonical serialization must remain directly owned by its infrastructure context.",
  )
  assert.match(
    operationalStateCanonicalSource,
    /export function digestOperationalStateRecord/,
    "Operational State record integrity digests must remain directly owned by its infrastructure context.",
  )
})


test("Operational State fact identity belongs to its bounded context and exposes a public application contract", async () => {
  const sharedDomainFiles = await listDirectoryNames(
    path.join(sourceRoot, "shared/domain"),
  )
  const operationalStateDomainFiles = await listDirectoryNames(
    path.join(sourceRoot, "operational-state/domain"),
  )
  const sharedInfrastructureFiles = await listDirectoryNames(
    path.join(sourceRoot, "shared/infrastructure"),
  )
  const operationalStateIdentitySource = await readFile(
    path.join(sourceRoot, "operational-state/domain/durable-fact-identity.js"),
    "utf8",
  )
  const operationalStateIdentityContractSource = await readFile(
    path.join(sourceRoot, "operational-state/application/durable-fact-identity.js"),
    "utf8",
  )

  assert.equal(
    sharedDomainFiles.includes("durable-fact-identity.js"),
    false,
    "Durable-fact identity constraints belong to Operational State, not generic shared domain.",
  )
  assert.ok(
    operationalStateDomainFiles.includes("durable-fact-identity.js"),
    "Operational State domain must own durable-fact identity constraints and canonical identity validation.",
  )
  assert.match(
    operationalStateIdentitySource,
    /export const MAX_FACT_ID_LENGTH/,
    "The maximum durable-fact identity length must be defined by Operational State.",
  )
  assert.match(
    operationalStateIdentityContractSource,
    /from ["']\.\.\/domain\/durable-fact-identity\.js["']/,
    "Cross-context consumers must use the public Operational State application identity contract.",
  )
  assert.equal(
    sharedInfrastructureFiles.includes("durable-fact-hash.js"),
    false,
    "Shared infrastructure must not expose a durable-fact-specific hashing contract.",
  )
  assert.ok(
    sharedInfrastructureFiles.includes("sha256.js"),
    "Shared infrastructure may expose the generic SHA-256 primitive without owning durable-fact semantics.",
  )
})


test("Operational State record schema bounds remain owned by its infrastructure context", async () => {
  const sharedDomainFiles = await listDirectoryNames(
    path.join(sourceRoot, "shared/domain"),
  )
  const operationalStateSchemaSource = await readFile(
    path.join(sourceRoot, "operational-state/infrastructure/helpers/fact-schema.js"),
    "utf8",
  )

  assert.equal(
    sharedDomainFiles.includes("durable-fact-schema.js"),
    false,
    "Shared domain must not own the Operational State record-envelope schema module.",
  )
  assert.match(
    operationalStateSchemaSource,
    /export const FORMAT_VERSION/,
    "Operational State format version must be defined by its owning infrastructure context.",
  )
  assert.match(
    operationalStateSchemaSource,
    /export const MAX_RECORD_BYTES/,
    "Operational State record-size bounds must be defined by its owning infrastructure context.",
  )
})


test("Trading History HTTP infrastructure does not import or name YouTube Manager", async () => {
  const modules = await collectProductionModules({ directory: sourceRoot })
  const violations = modules
    .filter(({ file }) =>
      file.startsWith("apps/harvester/src/infrastructure/http/trading-history-api") ||
      file.startsWith("apps/harvester/src/bootstrap/trading-history/")
    )
    .filter(({ source }) => /youtube-manager|YoutubeManager|youtubeManager/.test(source))
    .map(({ file }) => file)
    .sort()

  assert.deepEqual(
    violations,
    [],
    [
      "Trading History transport and composition must not depend on YouTube Manager's private infrastructure or feature-specific request/availability fields.",
      "The process-level local API composition root injects feature-owned request handlers through a neutral additionalRequestHandler port.",
      JSON.stringify(violations, null, 2),
    ].join("\\n"),
  )
})
