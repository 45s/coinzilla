import { existsSync, readFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { defaultLogger } from "@coinzilla/utils"
import { runGitCommand } from "../../../scripts/lib/git/run-git-command.js"

const APP_ROOT = fileURLToPath(new URL("../", import.meta.url))
const CONTRACT_PATH = path.join(APP_ROOT, "docs", "testing", "critical-behaviors.json")
const VALID_RUNTIME_STATUSES = new Set(["active", "offline-only", "disabled-by-design"])
const VALID_TEST_KINDS = new Set(["normal", "failure", "integration"])

function isSafeRelativePath(value) {
  return typeof value === "string" &&
    value.length > 0 &&
    !value.startsWith("/") &&
    !value.split("/").includes("..") &&
    !value.includes("\\")
}

export function readChangedFiles({
  env = process.env,
  runGit = runGitCommand,
} = {}) {
  const baseSha = env.GITHUB_BASE_SHA
  const headSha = env.GITHUB_HEAD_SHA
  if (!baseSha || !headSha) {
    return []
  }

  const result = runGit({
    cwd: APP_ROOT,
    args: ["diff", "--find-renames", "--diff-filter=ACMRT", "--name-only", "-z", `${baseSha}...${headSha}`],
  })
  if (result.status !== 0) {
    throw result.error ?? new Error(`Unable to read changed Harvester files: ${result.stderr}`)
  }
  return result.stdout.split("\0")
    .filter(Boolean)
    .map((filePath) => filePath.startsWith("apps/harvester/")
      ? filePath.slice("apps/harvester/".length)
      : filePath)
}

function readContractFile({ readFile, relativePath }) {
  try {
    return readFile(relativePath)
  } catch {
    return undefined
  }
}

function validateBehaviorInvariants({ behavior, errors }) {
  if (!Array.isArray(behavior.invariants) || behavior.invariants.length === 0) {
    errors.push(`Critical behavior ${behavior.id} must document authoritative domain invariants.`)
    return
  }
  for (const invariant of behavior.invariants) {
    if (typeof invariant !== "string" || invariant.trim().length === 0) {
      errors.push(`Critical behavior ${behavior.id} contains an invalid domain invariant.`)
    }
  }
}

function validateRuntimeStatus({ behavior, errors }) {
  if (!VALID_RUNTIME_STATUSES.has(behavior.runtimeStatus)) {
    errors.push(`Critical behavior ${behavior.id} must declare its runtimeStatus.`)
  }
  if (
    behavior.runtimeStatus !== "active" &&
    (typeof behavior.limitation !== "string" || behavior.limitation.length === 0)
  ) {
    errors.push(`Critical behavior ${behavior.id} must document its runtime limitation.`)
  }
}

function validateSourceModules({ behavior, errors, readFile, sourceOwners }) {
  if (!Array.isArray(behavior.sourceModules) || behavior.sourceModules.length === 0) {
    errors.push(`Critical behavior ${behavior.id} must identify at least one production source module.`)
    return
  }

  for (const sourcePath of behavior.sourceModules) {
    if (!isSafeRelativePath(sourcePath) || !sourcePath.startsWith("src/")) {
      errors.push(`Critical behavior ${behavior.id} has an invalid production source path: ${sourcePath}.`)
      continue
    }
    const source = readContractFile({
      readFile,
      relativePath: sourcePath,
    })
    if (typeof source !== "string") {
      errors.push(`Critical behavior ${behavior.id} references missing production source: ${sourcePath}.`)
    }
    const owners = sourceOwners.get(sourcePath) ?? new Set()
    owners.add(behavior.id)
    sourceOwners.set(sourcePath, owners)
  }
}

function isValidTestCase(testCase) {
  return Boolean(
    testCase &&
    isSafeRelativePath(testCase.path) &&
    (testCase.path.startsWith("src/") || testCase.path.startsWith("test/")) &&
    typeof testCase.name === "string" &&
    testCase.name.length > 0 &&
    VALID_TEST_KINDS.has(testCase.kind),
  )
}

function hasNamedTestCase({ testSource, name }) {
  const expectedTitle = JSON.stringify(name)
  const callNames = ["nodeTest", "test", "it", "runDogeTradingReplayTest"]
  for (const line of testSource.split("\n")) {
    const candidate = line.trimStart()
    for (const callName of callNames) {
      const callPrefix = `${callName}(`
      if (!candidate.startsWith(callPrefix)) {
        continue
      }
      const actualTitle = candidate.slice(callPrefix.length).trimStart()
      if (actualTitle.startsWith(expectedTitle)) {
        return true
      }
    }
  }
  return false
}

function validateTestCase({ behavior, testCase, errors, readFile, testKinds }) {
  if (!isValidTestCase(testCase)) {
    errors.push(`Critical behavior ${behavior.id} contains an invalid named test mapping.`)
    return
  }

  testKinds.add(testCase.kind)
  const testSource = readContractFile({
    readFile,
    relativePath: testCase.path,
  })
  if (typeof testSource !== "string") {
    errors.push(`Critical behavior ${behavior.id} references missing test file: ${testCase.path}.`)
  } else if (!hasNamedTestCase({
    testSource,
    name: testCase.name,
  })) {
    errors.push(`Critical behavior ${behavior.id} references missing regression test "${testCase.name}" in ${testCase.path}.`)
  }
}

function validateTestKinds({ behavior, testKinds, errors }) {
  if (!testKinds.has("normal")) {
    errors.push(`Critical behavior ${behavior.id} must map at least one normal-path regression test.`)
  }
  if (!testKinds.has("failure")) {
    errors.push(`Critical behavior ${behavior.id} must map at least one failure-path regression test.`)
  }
  if (behavior.integrationRequired === true && !testKinds.has("integration")) {
    errors.push(`Critical behavior ${behavior.id} requires integration/replay evidence but none is mapped.`)
  }
}

function validateTestMappings({ behavior, errors, readFile }) {
  if (!Array.isArray(behavior.tests) || behavior.tests.length === 0) {
    errors.push(`Critical behavior ${behavior.id} must identify named regression tests.`)
    return
  }

  const testKinds = new Set()
  for (const testCase of behavior.tests) {
    validateTestCase({
      behavior,
      testCase,
      errors,
      readFile,
      testKinds,
    })
  }
  validateTestKinds({
    behavior,
    testKinds,
    errors,
  })
}

function validateBehavior({ behavior, errors, readFile, sourceOwners }) {
  if (!behavior || typeof behavior.id !== "string" || behavior.id.length === 0) {
    errors.push("Every critical behavior must have a non-empty stable id.")
    return
  }
  if (typeof behavior.title !== "string" || behavior.title.length === 0) {
    errors.push(`Critical behavior ${behavior.id} must have a descriptive title.`)
  }
  if (
    behavior.integrationRequired !== undefined &&
    typeof behavior.integrationRequired !== "boolean"
  ) {
    errors.push(`Critical behavior ${behavior.id} must declare integrationRequired as a boolean.`)
  }
  validateBehaviorInvariants({
    behavior,
    errors,
  })
  validateRuntimeStatus({
    behavior,
    errors,
  })
  validateSourceModules({
    behavior,
    errors,
    readFile,
    sourceOwners,
  })
  validateTestMappings({
    behavior,
    errors,
    readFile,
  })
}

function validateBehaviorInventory({ behaviors, errors, readFile, sourceOwners }) {
  const behaviorIds = new Set()
  for (const behavior of behaviors) {
    if (behavior?.id && behaviorIds.has(behavior.id)) {
      errors.push(`Critical behavior id ${behavior.id} is duplicated.`)
    }
    if (behavior?.id) {
      behaviorIds.add(behavior.id)
    }
    validateBehavior({
      behavior,
      errors,
      readFile,
      sourceOwners,
    })
  }
}

function validateCriticalPathPrefixes({ contract, errors }) {
  const declaredPrefixes = Array.isArray(contract.criticalPathPrefixes)
    ? contract.criticalPathPrefixes
    : []
  const criticalPathPrefixes = declaredPrefixes.filter((prefix) =>
    isSafeRelativePath(prefix) && prefix.startsWith("src/"),
  )
  if (criticalPathPrefixes.length === 0) {
    errors.push("Critical behavior inventory must define at least one valid critical source path prefix.")
  }
  if (criticalPathPrefixes.length !== declaredPrefixes.length) {
    errors.push("Critical behavior inventory contains an invalid critical source path prefix.")
  }
  return criticalPathPrefixes
}

function validateCoverageBaseline({ coverageBaseline, errors }) {
  const hasIdentity = typeof coverageBaseline?.baseDevelopSha === "string" &&
    typeof coverageBaseline?.measuredPrHeadSha === "string" &&
    coverageBaseline.sourceTreeMatchesDevelop === true
  const hasRun = Number.isInteger(coverageBaseline?.workflowRunId) &&
    Number.isInteger(coverageBaseline?.harvesterJobId)
  const metrics = ["lines", "branches", "functions"]
  const hasAggregate = metrics.every((metric) =>
    Number.isFinite(coverageBaseline?.aggregate?.[metric]),
  )
  if (!hasIdentity || !hasRun || !hasAggregate) {
    errors.push("Critical module coverage baseline must identify the exact develop source, CI run/job and aggregate metrics.")
  }
}

function validateCoverageMetric({ entry, metric, errors }) {
  const minimum = entry.minimum?.[metric]
  if (entry.baselineStatus === "new") {
    if (entry.baseline !== undefined && entry.baseline !== null) {
      errors.push(`New critical module ${entry.path} must not claim an unmeasured baseline.`)
    }
    if (minimum !== 80) {
      errors.push(`New critical module ${entry.path} must meet the initial ${metric} coverage floor of 80.00%.`)
    }
    return
  }

  const baseline = entry.baseline?.[metric]
  if (
    !Number.isFinite(baseline) ||
    !Number.isFinite(minimum) ||
    baseline < 0 ||
    baseline > 100 ||
    minimum < 0 ||
    minimum > baseline
  ) {
    errors.push(`Critical module coverage for ${entry.path} has an invalid ${metric} floor or baseline.`)
    return
  }

  const expectedMinimum = Math.min(95, Math.floor(baseline / 5) * 5)
  if (minimum !== expectedMinimum) {
    errors.push(
      `Critical module coverage for ${entry.path} has a ${metric} floor of ${minimum.toFixed(2)}%; the measured-baseline policy requires ${expectedMinimum.toFixed(2)}%.`,
    )
  }
}

function validateModuleCoverageEntry({ entry, coveragePaths, sourceOwners, errors }) {
  if (!entry || !isSafeRelativePath(entry.path) || !entry.path.startsWith("src/")) {
    errors.push("Critical module coverage contains an invalid source path.")
    return
  }
  if (coveragePaths.has(entry.path)) {
    errors.push(`Critical module coverage path ${entry.path} is duplicated.`)
  }
  coveragePaths.add(entry.path)
  if (!sourceOwners.has(entry.path)) {
    errors.push(`Critical module coverage path ${entry.path} has no behavior owner.`)
  }
  for (const metric of ["lines", "branches", "functions"]) {
    validateCoverageMetric({
      entry,
      metric,
      errors,
    })
  }
}

function validateModuleCoverageInventory({ contract, criticalPathPrefixes, sourceOwners, errors }) {
  if (!Array.isArray(contract.moduleCoverage) || contract.moduleCoverage.length === 0) {
    errors.push("Critical behavior inventory must define measured per-module coverage floors.")
    return
  }

  for (const sourcePath of sourceOwners.keys()) {
    const isCoveredByCriticalPrefix = criticalPathPrefixes.some((prefix) =>
      sourcePath === prefix || (prefix.endsWith("/") && sourcePath.startsWith(prefix)),
    )
    if (!isCoveredByCriticalPrefix) {
      errors.push(`Critical source module ${sourcePath} is outside declared critical path prefixes.`)
    }
  }

  const coveragePaths = new Set()
  for (const entry of contract.moduleCoverage) {
    validateModuleCoverageEntry({
      entry,
      coveragePaths,
      sourceOwners,
      errors,
    })
  }

  for (const sourcePath of sourceOwners.keys()) {
    if (!coveragePaths.has(sourcePath)) {
      errors.push(`Critical source module ${sourcePath} has no measured coverage floor.`)
    }
  }
}

function validateChangedFiles({ criticalPathPrefixes, changedFiles, sourceOwners, errors }) {
  const affectedBehaviorIds = new Set()
  for (const changedPath of changedFiles) {
    if (!isSafeRelativePath(changedPath)) {
      errors.push(`Changed critical source path is invalid: ${changedPath}.`)
      continue
    }
    if (changedPath.endsWith(".test.js")) {
      continue
    }
    const isCriticalPath = criticalPathPrefixes.some((prefix) =>
      changedPath === prefix || (prefix.endsWith("/") && changedPath.startsWith(prefix)),
    )
    if (!isCriticalPath) {
      continue
    }
    const owners = sourceOwners.get(changedPath)
    if (!owners || owners.size === 0) {
      errors.push(`Changed critical source ${changedPath} has no behavior owner in the inventory.`)
      continue
    }
    for (const behaviorId of owners) {
      affectedBehaviorIds.add(behaviorId)
    }
  }
  return [...affectedBehaviorIds].sort()
}

/**
 * Validate the critical behavior inventory and its named regression evidence.
 *
 * @param {object} options
 * @param {object} options.contract Versioned behavior inventory.
 * @param {string[]} [options.changedFiles] App-relative changed paths.
 * @param {Function} options.readFile Injected app-relative file reader.
 * @returns {{ errors: string[], affectedBehaviorIds: string[] }}
 */
export function validateCriticalBehaviorContract({
  contract,
  changedFiles = [],
  readFile,
} = {}) {
  const errors = []
  if (typeof readFile !== "function") {
    errors.push("A file reader is required to validate critical behavior evidence.")
  }
  if (contract?.schemaVersion !== 1 || !Array.isArray(contract.behaviors)) {
    errors.push("Critical behavior inventory must use schemaVersion 1 and define behaviors.")
  }
  if (Array.isArray(contract?.behaviors) && contract.behaviors.length === 0) {
    errors.push("Critical behavior inventory must define at least one critical behavior.")
  }
  if (errors.length > 0) {
    return {
      errors,
      affectedBehaviorIds: [],
    }
  }

  if (!Array.isArray(changedFiles)) {
    errors.push("Changed critical source paths must be supplied as an array.")
  }
  const criticalPathPrefixes = validateCriticalPathPrefixes({
    contract,
    errors,
  })
  const sourceOwners = new Map()
  validateBehaviorInventory({
    behaviors: contract.behaviors,
    errors,
    readFile,
    sourceOwners,
  })
  validateCoverageBaseline({
    coverageBaseline: contract.coverageBaseline,
    errors,
  })
  validateModuleCoverageInventory({
    contract,
    criticalPathPrefixes,
    sourceOwners,
    errors,
  })
  const affectedBehaviorIds = validateChangedFiles({
    criticalPathPrefixes,
    changedFiles: Array.isArray(changedFiles) ? changedFiles : [],
    sourceOwners,
    errors,
  })
  return {
    errors,
    affectedBehaviorIds,
  }
}

function runCriticalBehaviorContractCheck() {
  const contract = JSON.parse(readFileSync(CONTRACT_PATH, "utf8"))
  const result = validateCriticalBehaviorContract({
    contract,
    changedFiles: readChangedFiles(),
    readFile: (relativePath) => {
      const absolutePath = path.resolve(APP_ROOT, relativePath)
      if (!absolutePath.startsWith(APP_ROOT)) {
        throw new Error(`Refusing to read outside Harvester: ${relativePath}`)
      }
      return existsSync(absolutePath) ? readFileSync(absolutePath, "utf8") : undefined
    },
  })

  if (result.errors.length > 0) {
    defaultLogger.error({
      message: "Harvester critical behavior contract validation failed",
      errors: result.errors,
    })
    process.exitCode = 1
  } else {
    defaultLogger.info({
      message: "Harvester critical behavior inventory validated",
      behaviorCount: contract.behaviors.length,
      affectedBehaviorIds: result.affectedBehaviorIds,
    })
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  runCriticalBehaviorContractCheck()
}
