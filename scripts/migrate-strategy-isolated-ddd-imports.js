import fs from "node:fs"
import path from "node:path"
import { execFileSync } from "node:child_process"

const root = process.cwd()
const prefixMoves = [
  ["apps/harvester/src/domain/strategies/conservative/", "apps/harvester/src/strategies/coin-grabber/conservative/domain/"],
  ["apps/harvester/src/domain/strategies/recovery-seller/", "apps/harvester/src/strategies/legacy-position-reducer/domain/"],
  ["apps/harvester/src/use-cases/strategies/coin-grabber-conservative/", "apps/harvester/src/strategies/coin-grabber/conservative/use-cases/"],
  ["apps/harvester/src/use-cases/strategies/recovery-seller/", "apps/harvester/src/strategies/legacy-position-reducer/use-cases/"],
]
const exactMoves = new Map([
  ["apps/harvester/src/bootstrap/create-legacy-position-reducer-runtime-dispatch.js", "apps/harvester/src/strategies/legacy-position-reducer/bootstrap/runtime-dispatch.js"],
  ["apps/harvester/src/bootstrap/create-legacy-position-reducer-runtime-dispatch.test.js", "apps/harvester/src/strategies/legacy-position-reducer/bootstrap/runtime-dispatch.test.js"],
  ["apps/harvester/src/bootstrap/recovery-seller-runtime.integration.test.js", "apps/harvester/src/strategies/legacy-position-reducer/bootstrap/runtime.integration.test.js"],
  ["apps/harvester/src/domain/strategies/strategy-ids.js", "apps/harvester/src/shared/domain/strategy-ids.js"],
  ["apps/harvester/src/domain/strategies/strategy-ids.test.js", "apps/harvester/src/shared/domain/strategy-ids.test.js"],
])
function mapPath(value) {
  if (exactMoves.has(value)) return exactMoves.get(value)
  for (const [from, to] of prefixMoves) if (value.startsWith(from)) return to + value.slice(from.length)
  return value
}
function originalPath(value) {
  for (const [from, to] of exactMoves) if (value === to) return from
  for (const [from, to] of prefixMoves) if (value.startsWith(to)) return from + value.slice(to.length)
  return value
}
function normalize(value) {
  const parts = []
  for (const part of value.split("/")) {
    if (!part || part === ".") continue
    if (part === "..") parts.pop()
    else parts.push(part)
  }
  return parts.join("/")
}
const tracked = execFileSync("git", ["ls-files", "-z"], { encoding: "utf8" }).split("\0").filter(Boolean)
const trackedSet = new Set(tracked)
function existsRepoPath(value) {
  return trackedSet.has(value) || fs.existsSync(path.join(root, value))
}
function resolveImportTarget(importerOldPath, specifier) {
  if (specifier.includes("?") || specifier.includes("#")) return null
  const raw = normalize(path.posix.join(path.posix.dirname(importerOldPath), specifier))
  const candidates = [raw, raw + ".js", raw + ".json", raw + "/index.js"]
  for (const candidate of candidates) {
    const mapped = mapPath(candidate)
    if (existsRepoPath(mapped) || existsRepoPath(candidate)) {
      return {
        target: mapped,
        isDirectoryIndex: candidate.endsWith("/index.js") &&
          !specifier.endsWith("/index.js") && !specifier.endsWith("/index"),
      }
    }
  }
  return null
}
function makeRelative(importerPath, targetPath, originalSpecifier, isDirectoryIndex) {
  const effectiveTarget = isDirectoryIndex ? path.posix.dirname(targetPath) : targetPath
  let relative = path.posix.relative(path.posix.dirname(importerPath), effectiveTarget)
  if (!relative) relative = "."
  if (!relative.startsWith(".")) relative = "./" + relative
  if (!isDirectoryIndex && !originalSpecifier.endsWith(".js") && !originalSpecifier.endsWith(".json")) {
    if (relative.endsWith(".js")) relative = relative.slice(0, -3)
    if (relative.endsWith(".json")) relative = relative.slice(0, -5)
  }
  return relative
}
const importPattern = /(\bfrom\s*|\bimport\s*(?:\(\s*)?|\brequire\s*\(\s*)(["'])(\.\.?\/[^"']+)\2/g
const replacements = [
  ["src/domain/strategies/conservative/", "src/strategies/coin-grabber/conservative/domain/"],
  ["src/domain/strategies/recovery-seller/", "src/strategies/legacy-position-reducer/domain/"],
  ["src/use-cases/strategies/coin-grabber-conservative/", "src/strategies/coin-grabber/conservative/use-cases/"],
  ["src/use-cases/strategies/recovery-seller/", "src/strategies/legacy-position-reducer/use-cases/"],
  ["src/domain/strategies/strategy-ids.js", "src/shared/domain/strategy-ids.js"],
  ["src/domain/strategies/strategy-ids.test.js", "src/shared/domain/strategy-ids.test.js"],
  ["src/bootstrap/create-legacy-position-reducer-runtime-dispatch.js", "src/strategies/legacy-position-reducer/bootstrap/runtime-dispatch.js"],
  ["src/bootstrap/create-legacy-position-reducer-runtime-dispatch.test.js", "src/strategies/legacy-position-reducer/bootstrap/runtime-dispatch.test.js"],
  ["src/bootstrap/recovery-seller-runtime.integration.test.js", "src/strategies/legacy-position-reducer/bootstrap/runtime.integration.test.js"],
]
let changedFiles = 0
let changedImports = 0
for (const currentPath of tracked) {
  if (!/\.(?:js|mjs|cjs|json|md)$/.test(currentPath)) continue
  if (currentPath.startsWith("apps/harvester/docs/audits/") ||
      currentPath.startsWith("apps/harvester/docs/incidents/") ||
      currentPath.startsWith("apps/harvester/docs/reports/") ||
      currentPath.startsWith("apps/harvester/docs/sessions/")) continue
  const absolute = path.join(root, currentPath)
  if (!fs.existsSync(absolute) || !fs.statSync(absolute).isFile()) continue
  const original = fs.readFileSync(absolute, "utf8")
  let next = original
  if (/\.(?:js|mjs|cjs)$/.test(currentPath)) {
    const importerOldPath = originalPath(currentPath)
    next = next.replace(importPattern, (whole, prefix, quote, specifier) => {
      const resolved = resolveImportTarget(importerOldPath, specifier)
      if (!resolved) return whole
      const replacement = makeRelative(currentPath, resolved.target, specifier, resolved.isDirectoryIndex)
      if (replacement === specifier) return whole
      changedImports += 1
      return prefix + quote + replacement + quote
    })
  }
  for (const [from, to] of replacements) next = next.split(from).join(to)
  if (next !== original) {
    fs.writeFileSync(absolute, next)
    changedFiles += 1
  }
}
function writeFile(relativePath, content) {
  const absolute = path.join(root, relativePath)
  fs.mkdirSync(path.dirname(absolute), { recursive: true })
  fs.writeFileSync(absolute, content)
}
writeFile("apps/harvester/src/strategies/coin-grabber/conservative/index.js",
  "// Public API for the Conservative Coin Grabber bounded context.\n" +
  "export { RecoveryLedger } from \"./domain/recovery-ledger.js\"\n" +
  "export { conservativeStrategyPolicy } from \"./domain/strategy-policy.js\"\n" +
  "export { makeConservativeTradingEngine } from \"./use-cases/trading-engine.js\"\n" +
  "export { createConservativeLatestTransitionEvaluator as createLatestTransitionEvaluator } from \"./use-cases/create-latest-transition-evaluator.js\"\n" +
  "export { createPortfolioCapabilities } from \"./use-cases/create-portfolio-capabilities.js\"\n" +
  "export { createConservativeShutdownParticipant } from \"./bootstrap/create-conservative-shutdown-participant.js\"\n")
writeFile("apps/harvester/src/strategies/legacy-position-reducer/index.js",
  "// Public API for the Legacy Position Reducer bounded context.\n" +
  "export {\n" +
  "  createLegacyPosition,\n" +
  "  createLegacyPositionAccounting,\n" +
  "  calculateLegacySellQuantity,\n" +
  "  recordLegacySale,\n" +
  "  applyLegacySellAllocation,\n" +
  "} from \"./domain/legacy-position.js\"\n" +
  "export { createLegacyPositionReducerRuntimeDispatch } from \"./bootstrap/runtime-dispatch.js\"\n" +
  "export { createLegacyPositionReducerStopWorkflow } from \"./use-cases/create-stop-workflow.js\"\n" +
  "export { createLegacyPositionReducerAccountingWorkflow } from \"./use-cases/create-accounting-workflow.js\"\n" +
  "export { evaluateLegacyPositionReducerTransitionForMarket } from \"./use-cases/evaluate-transition-for-market.js\"\n" +
  "export { createLegacyPositionReducerActionAuthorizer } from \"./use-cases/create-action-authorizer.js\"\n")
const sharedOrderRegistryPath = "apps/harvester/src/use-cases/shared-order-registry.integration.test.js"
if (fs.existsSync(path.join(root, sharedOrderRegistryPath))) {
  let s = fs.readFileSync(path.join(root, sharedOrderRegistryPath), "utf8")
  s = s.replace(
    "import { RecoveryLedger } from \"../domain/strategies/conservative/recovery-ledger.js\"\nimport { StrategyId } from \"../domain/strategies/strategy-ids.js\"\nimport { conservativeStrategyPolicy } from \"../domain/strategies/conservative/strategy-policy.js\"\nimport { makeConservativeTradingEngine } from \"./conservative-trading-engine.js\"\nimport { createLegacyPositionReducerAccountingWorkflow } from \"./strategies/recovery-seller/create-accounting-workflow.js\"\nimport { createLegacyPositionReducerStopWorkflow } from \"./strategies/recovery-seller/create-stop-workflow.js\"\n",
    "import { StrategyId } from \"../shared/domain/strategy-ids.js\"\n" +
    "import {\n  RecoveryLedger,\n  conservativeStrategyPolicy,\n  makeConservativeTradingEngine,\n} from \"../strategies/coin-grabber/conservative/index.js\"\n" +
    "import {\n  createLegacyPositionReducerAccountingWorkflow,\n  createLegacyPositionReducerStopWorkflow,\n  createLegacyPositionReducerActionAuthorizer,\n} from \"../strategies/legacy-position-reducer/index.js\"\n"
  )
  s = s.replace("    strategyPolicy: conservativeStrategyPolicy,\n", "    strategyPolicy: conservativeStrategyPolicy,\n    createLegacyPositionReducerActionAuthorizer,\n")
  fs.writeFileSync(path.join(root, sharedOrderRegistryPath), s)
}
const conservativeContextPath = "apps/harvester/src/strategies/coin-grabber/conservative/use-cases/create-engine-evaluation-context.js"
if (fs.existsSync(path.join(root, conservativeContextPath))) {
  let s = fs.readFileSync(path.join(root, conservativeContextPath), "utf8")
  s = s.replace("import { createLegacyPositionReducerActionAuthorizer } from \"../recovery-seller/create-action-authorizer.js\"\n", "")
  const start = s.indexOf("function createEngineLegacyPositionReducerActionAuthorizer({ context, dependencies } = {}) {")
  const end = s.indexOf("\nfunction createLatestTransitionEvaluatorDependencies", start)
  if (start < 0 || end < 0) throw new Error("Could not locate Conservative LPR authorizer composition boundary.")
  const replacement =
    "function createEngineLegacyPositionReducerActionAuthorizer({ context, dependencies } = {}) {\n" +
    "  const legacyPositionReducerPairs = dependencies.legacyPositionReducerPairs ?? dependencies.recoverySellerPairs\n" +
    "  if (Object.keys(legacyPositionReducerPairs ?? {}).length === 0) return undefined\n" +
    "  const createAuthorizer = dependencies.createLegacyPositionReducerActionAuthorizer\n" +
    "  if (typeof createAuthorizer !== \"function\") {\n" +
    "    throw new TypeError(\"Shared bootstrap must inject the public Legacy Position Reducer action-authorizer factory\")\n" +
    "  }\n" +
    "  return createAuthorizer({\n" +
    "    state: context.state,\n" +
    "    legacyPositionReducerPairs,\n" +
    "    legacyPositionReducerStopWorkflow: dependencies.legacyPositionReducerStopWorkflow ?? dependencies.recoverySellerStopWorkflow,\n" +
    "    getPortfolio: dependencies.getPortfolio,\n" +
    "    getAccountSnapshot: dependencies.getAccountSnapshot,\n" +
    "    getAdditionalTrackedBaseQuantity: dependencies.getAdditionalTrackedBaseQuantity,\n" +
    "    getAdditionalTrackedQuoteCashFlow: dependencies.getAdditionalTrackedQuoteCashFlow,\n" +
    "    allocateOrderCommitments,\n" +
    "  })\n" +
    "}\n"
  s = s.slice(0, start) + replacement + s.slice(end + 1)
  fs.writeFileSync(path.join(root, conservativeContextPath), s)
}
const runtimeContextsPath = "apps/harvester/src/shared/bootstrap/start-harvester-runtime-contexts.js"
if (fs.existsSync(path.join(root, runtimeContextsPath))) {
  let s = fs.readFileSync(path.join(root, runtimeContextsPath), "utf8")
  s = s.replace(
    "import { createLegacyPosition, createLegacyPositionAccounting } from \"../../strategies/legacy-position-reducer/index.js\"",
    "import { createLegacyPosition, createLegacyPositionAccounting, createLegacyPositionReducerActionAuthorizer } from \"../../strategies/legacy-position-reducer/index.js\""
  )
  s = s.replace("      createLatestTransitionEvaluator,\n", "      createLatestTransitionEvaluator,\n      createLegacyPositionReducerActionAuthorizer,\n")
  fs.writeFileSync(path.join(root, runtimeContextsPath), s)
}
const evaluatorTestPath = "apps/harvester/src/strategies/coin-grabber/conservative/use-cases/create-engine-evaluation-context.test.js"
if (fs.existsSync(path.join(root, evaluatorTestPath))) {
  let s = fs.readFileSync(path.join(root, evaluatorTestPath), "utf8")
  const oldBlock =
    "  const canonical = createEngineLegacyPositionReducerActionAuthorizer({\n" +
    "    context: { state: {} },\n" +
    "    dependencies: {\n" +
    "      ...sharedDependencies,\n" +
    "      legacyPositionReducerPairs: { ADAUSDT: { enabled: true } },\n" +
    "      legacyPositionReducerStopWorkflow: stopWorkflow,\n" +
    "    },\n" +
    "  })\n" +
    "  const historical = createEngineRecoverySellerActionAuthorizer({\n" +
    "    context: { state: {} },\n" +
    "    dependencies: {\n" +
    "      ...sharedDependencies,\n" +
    "      recoverySellerPairs: { ADAUSDT: { enabled: true } },\n" +
    "      recoverySellerStopWorkflow: stopWorkflow,\n" +
    "    },\n" +
    "  })\n" +
    "\n" +
    "  assert.equal(typeof canonical, \"function\", \"Canonical LPR routes must create the account-wide authorizer.\")\n" +
    "  assert.equal(typeof historical, \"function\", \"Historical Recovery Seller dependencies must map at the explicit compatibility boundary.\")\n"
  const newBlock =
    "  const received = []\n" +
    "  const createLegacyPositionReducerActionAuthorizer = (input) => {\n" +
    "    received.push(input)\n" +
    "    return () => ({ ok: true })\n" +
    "  }\n" +
    "  const canonical = createEngineLegacyPositionReducerActionAuthorizer({\n" +
    "    context: { state: {} },\n" +
    "    dependencies: {\n" +
    "      ...sharedDependencies,\n" +
    "      legacyPositionReducerPairs: { ADAUSDT: { enabled: true } },\n" +
    "      legacyPositionReducerStopWorkflow: stopWorkflow,\n" +
    "      createLegacyPositionReducerActionAuthorizer,\n" +
    "    },\n" +
    "  })\n" +
    "  const historical = createEngineRecoverySellerActionAuthorizer({\n" +
    "    context: { state: {} },\n" +
    "    dependencies: {\n" +
    "      ...sharedDependencies,\n" +
    "      recoverySellerPairs: { ADAUSDT: { enabled: true } },\n" +
    "      recoverySellerStopWorkflow: stopWorkflow,\n" +
    "      createLegacyPositionReducerActionAuthorizer,\n" +
    "    },\n" +
    "  })\n" +
    "\n" +
    "  assert.equal(typeof canonical, \"function\", \"Canonical LPR routes must create the account-wide authorizer.\")\n" +
    "  assert.equal(typeof historical, \"function\", \"Historical Recovery Seller dependencies must map at the explicit compatibility boundary.\")\n" +
    "  assert.equal(received[0].legacyPositionReducerPairs.ADAUSDT.enabled, true)\n" +
    "  assert.equal(received[1].legacyPositionReducerPairs.ADAUSDT.enabled, true)\n" +
    "  assert.equal(received[1].legacyPositionReducerStopWorkflow, stopWorkflow)\n"
  if (!s.includes(oldBlock)) throw new Error("Could not update LPR action-authorizer composition test.")
  s = s.replace(oldBlock, newBlock)
  const anchor = "nodeTest(\"fails closed when shared bootstrap does not inject the public strategy evaluator\", () => {"
  const newTest =
    "nodeTest(\"fails closed when configured LPR markets lack the public action-authorizer factory\", () => {\n" +
    "  assert.throws(\n" +
    "    () => createEngineLegacyPositionReducerActionAuthorizer({\n" +
    "      context: { state: {} },\n" +
    "      dependencies: { legacyPositionReducerPairs: { ADAUSDT: { enabled: true } } },\n" +
    "    }),\n" +
    "    /Shared bootstrap must inject the public Legacy Position Reducer action-authorizer factory/,\n" +
    "  )\n" +
    "})\n\n"
  if (!s.includes(newTest)) s = s.replace(anchor, newTest + anchor)
  fs.writeFileSync(path.join(root, evaluatorTestPath), s)
}
const ownershipTest = tracked.find(p => p.endsWith("strategy-use-case-ownership.test.js"))
if (ownershipTest) {
  let s = fs.readFileSync(path.join(root, ownershipTest), "utf8")
  s = s.replace(
    /const forbiddenDomainEntries = legacyDomainEntries\.filter\([\s\S]*?\n\s*\)\n/,
    "const forbiddenDomainEntries = legacyDomainEntries\n"
  )
  s = s.replace(
    "Strategy domain implementations must be owned by src/strategies/<strategy>/domain; only the documented shared-identity compatibility facade may remain.",
    "Strategy identity is owned by src/shared/domain; no strategy implementation or compatibility facade may remain in the generic domain root."
  )
  fs.writeFileSync(path.join(root, ownershipTest), s)
}
const layerTest = tracked.find(p => p.endsWith("layer-dependency-direction.test.js"))
if (layerTest) {
  let s = fs.readFileSync(path.join(root, layerTest), "utf8")
  const start = s.indexOf("const layerRoots = {")
  const end = s.indexOf("\n}", start)
  if (start >= 0 && end > start) {
    const replacement =
      "const layerRoots = {\n" +
      "  domain: [\"src/domain\", \"src/shared/domain\", \"src/strategies/coin-grabber/aggressive/domain\", \"src/strategies/coin-grabber/conservative/domain\", \"src/strategies/legacy-position-reducer/domain\"],\n" +
      "  application: [\"src/application\", \"src/shared/application\", \"src/strategies/coin-grabber/aggressive/application\", \"src/strategies/coin-grabber/conservative/application\", \"src/strategies/legacy-position-reducer/application\"],\n" +
      "  useCases: [\"src/use-cases\", \"src/shared/use-cases\", \"src/strategies/coin-grabber/aggressive/use-cases\", \"src/strategies/coin-grabber/conservative/use-cases\", \"src/strategies/legacy-position-reducer/use-cases\"],\n" +
      "  infrastructure: [\"src/infrastructure\", \"src/shared/infrastructure\", \"src/strategies/coin-grabber/aggressive/infrastructure\", \"src/strategies/coin-grabber/conservative/infrastructure\", \"src/strategies/legacy-position-reducer/infrastructure\"],\n" +
      "  bootstrap: [\"src/bootstrap\", \"src/shared/bootstrap\", \"src/strategies/coin-grabber/aggressive/bootstrap\", \"src/strategies/coin-grabber/conservative/bootstrap\", \"src/strategies/legacy-position-reducer/bootstrap\"],\n" +
      "}"
    s = s.slice(0, start) + replacement + s.slice(end + 2)
  }
  fs.writeFileSync(path.join(root, layerTest), s)
}
console.log("Rewrote " + changedFiles + " files and " + changedImports + " relative imports.")
