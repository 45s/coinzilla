import { createHash } from "node:crypto"
import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { createScenarioRunner } from "../../application/scenario-runner/create-scenario-runner.js"
import { normalizeStrategyId } from "../../domain/strategies/strategy-ids.js"
import { isTrustedProcessScenarioAdapter } from "../scenario-runner/create-process-scenario-adapter.js"
import {
  isValidScenarioInputSchema,
  validateScenarioInput,
} from "../../application/scenario-runner/validate-scenario-input.js"
import { validateScenarioGraph } from "../../application/scenario-runner/validate-scenario-graph.js"

const REPOSITORY_ROOT = fileURLToPath(new URL("../../../../..", import.meta.url))

function readGitValue({ args }) {
  return execFileSync("git", args, {
    cwd: REPOSITORY_ROOT,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim()
}

function resolveRepositoryIdentity({ sourceRevision }) {
  const missing = []
  const identity = {}
  let repositoryHead
  try {
    repositoryHead = readGitValue({
      args: ["rev-parse", "HEAD"],
    })
    identity.sourceTreeSha = readGitValue({
      args: ["rev-parse", "HEAD^{tree}"],
    })
    const status = readGitValue({
      args: ["status", "--porcelain"],
    })
    if (status) {
      missing.push("source checkout is not clean")
    }
  } catch {
    missing.push("immutable Git commit/tree and clean-checkout provenance are unavailable")
  }
  const expectedRevision = sourceRevision ?? process.env.COINZILLA_SOURCE_REVISION ?? repositoryHead
  const validRevision = typeof expectedRevision === "string" &&
    /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(expectedRevision)
  if (!validRevision) {
    missing.push("full immutable source commit SHA is unavailable")
  } else if (repositoryHead && expectedRevision.toLowerCase() !== repositoryHead.toLowerCase()) {
    missing.push("supplied source revision does not match the checked-out commit")
  }
  identity.sourceCommitSha = expectedRevision ?? null
  identity.checkedOutCommitSha = repositoryHead ?? null
  return {
    identity,
    missing,
  }
}

function readDependencyLockSha({ missing }) {
  try {
    return createHash("sha256")
      .update(readFileSync(resolve(REPOSITORY_ROOT, "pnpm-lock.yaml")))
      .digest("hex")
  } catch {
    missing.push("dependency lockfile provenance is unavailable")
    return null
  }
}

function resolveBuildArtifactSha({ buildProvenanceVerifier,
   buildProvenance }) {
  try {
    const artifactSha256 = buildProvenance?.artifactSha256
    const verified = typeof buildProvenanceVerifier === "function" &&
      buildProvenanceVerifier(buildProvenance) === true &&
      typeof artifactSha256 === "string" &&
      /^[a-f0-9]{64}$/i.test(artifactSha256)
    return verified ? artifactSha256.toLowerCase() : null
  } catch {
    return null
  }
}

function createScenarioReplayProvenance({
  sourceRevision,
  strategyRegistrations,
  buildProvenanceVerifier,
  buildProvenance,
}) {
  const { identity,
     missing } = resolveRepositoryIdentity({
    sourceRevision,
  })
  identity.dependencyLockSha256 = readDependencyLockSha({
    missing,
  })
  identity.runtimeIdentity = `${process.version}|${process.platform}|${process.arch}`
  identity.scenarioRegistrySha256 = createHash("sha256")
    .update(JSON.stringify(strategyRegistrations))
    .digest("hex")
  const buildArtifactSha256 = resolveBuildArtifactSha({
    buildProvenanceVerifier,
    buildProvenance,
  })
  if (buildArtifactSha256) {
    identity.buildArtifactSha256 = buildArtifactSha256
  } else {
    missing.push("verified build artifact provenance is unavailable")
  }
  return {
    verified: missing.length === 0,
    missing,
    identity,
  }
}

function publishScenarioRunUpdate({ eventBus,
   run }) {
  try {
    eventBus.publish({
      name: "scenario-run.updated",
      source: "scenario-runner",
      data: {
        runId: run.runId,
        strategyId: run.strategyId,
        scenarioId: run.scenarioId,
        status: run.status,
        updatedAt: run.updatedAt,
      },
    })
  } catch {
    // REST remains authoritative; notifications are best-effort.
  }
}


function resolveExecutionStatus({ executable,
   sourceStatus }) {
  if (executable) {
    return "EXECUTABLE"
  }
  if (sourceStatus === "PRELIMINARY") {
    return "PRELIMINARY"
  }
  return "BLOCKED"
}

function resolveAdapterReadiness({ adapter }) {
  if (!adapter) {
    return {
      executable: false,
      reason: "No execution adapter is registered for this strategy.",
    }
  }
  if (adapter.executionMode !== "simulation-only") {
    return {
      executable: false,
      reason: "The registered adapter is not explicitly simulation-only.",
    }
  }
  if (adapter.trustedOsSandboxVerified !== true &&
      adapter.trustedSimulationBoundaryVerified !== true) {
    return {
      executable: false,
      reason: adapter.readinessReason ??
        "The adapter was not created by the trusted process-adapter factory with a verified isolation boundary.",
    }
  }
  return {
    executable: true,
    reason: null,
  }
}

function deepFreeze(value) {
  const visited = new WeakSet()
  function freeze(item) {
    if (!item || typeof item !== "object" || visited.has(item)) {
      return item
    }
    visited.add(item)
    Object.freeze(item)
    for (const child of Object.values(item)) {
      freeze(child)
    }
    return item
  }
  return freeze(value)
}

function cloneAndFreeze(value) {
  return deepFreeze(structuredClone(value))
}

function validateNextScenarioBranchShape({ scenario, strategyId }) {
  const { nextScenarioIds } = scenario
  if (nextScenarioIds === undefined) {
    return
  }
  if (!Array.isArray(nextScenarioIds) || nextScenarioIds.length === 0 ||
      nextScenarioIds.some((scenarioId) =>
        typeof scenarioId !== "string" || !scenarioId.trim())) {
    throw new TypeError(`Invalid next-scenario branch links for ${strategyId}/${scenario.id}`)
  }
}

function validateScenarioRegistration({ scenario,
   strategyId,
   scenarioIds }) {
  if (
    typeof scenario?.id !== "string" ||
    !scenario.id.trim() ||
    typeof scenario.name !== "string" ||
    !scenario.name.trim() ||
    (scenario.readinessReasons !== undefined && !Array.isArray(scenario.readinessReasons))
  ) {
    throw new TypeError(`Invalid Scenario Runner scenario registration for ${strategyId}`)
  }
  if (scenarioIds.has(scenario.id)) {
    throw new TypeError(`Duplicate Scenario Runner scenario registration: ${strategyId}/${scenario.id}`)
  }
  scenarioIds.add(scenario.id)
  if (scenario.nextScenarioId !== undefined &&
      (typeof scenario.nextScenarioId !== "string" || !scenario.nextScenarioId.trim())) {
    throw new TypeError(`Invalid next-scenario link for ${strategyId}/${scenario.id}`)
  }
  validateNextScenarioBranchShape({
    scenario,
    strategyId,
  })
}

function validateNextScenarioLinks({ scenarios, scenarioIds, strategyId }) {
  for (const scenario of scenarios) {
    const nextScenarioIds = [
      ...(scenario.nextScenarioId === undefined ? [] : [scenario.nextScenarioId]),
      ...(scenario.nextScenarioIds ?? []),
    ]
    const uniqueNextScenarioIds = new Set(nextScenarioIds)
    if (uniqueNextScenarioIds.size !== nextScenarioIds.length) {
      throw new TypeError(`Duplicate next-scenario link for ${strategyId}/${scenario.id}`)
    }
    for (const nextScenarioId of nextScenarioIds) {
      if (nextScenarioId === scenario.id) {
        throw new TypeError(`Scenario ${strategyId}/${scenario.id} cannot link to itself`)
      }
      if (!scenarioIds.has(nextScenarioId)) {
        throw new TypeError(`Unknown next scenario "${nextScenarioId}" for ${strategyId}/${scenario.id}`)
      }
    }
  }
}

function validateStrategyRegistration({ registration,
   registeredIds,
   registeredKeys }) {
  if (
    typeof registration?.strategyId !== "string" ||
    !registration.strategyId.trim() ||
    typeof registration.strategyKey !== "string" ||
    !/^[A-Z][A-Z0-9_]*$/.test(registration.strategyKey) ||
    typeof registration.strategyName !== "string" ||
    !registration.strategyName.trim() ||
    !Array.isArray(registration.scenarios)
  ) {
    throw new TypeError("Each strategy registration requires an opaque ID, stable strategy key, display name and scenario list")
  }
  if (registeredIds.has(registration.strategyId)) {
    throw new TypeError(`Duplicate Scenario Runner strategy registration: ${registration.strategyId}`)
  }
  if (registeredKeys.has(registration.strategyKey)) {
    throw new TypeError(`Duplicate Scenario Runner strategy key: ${registration.strategyKey}`)
  }
  registeredIds.add(registration.strategyId)
  registeredKeys.add(registration.strategyKey)
  const scenarioIds = new Set()
  for (const scenario of registration.scenarios) {
    validateScenarioRegistration({
      scenario,
      strategyId: registration.strategyId,
      scenarioIds,
    })
  }
  validateNextScenarioLinks({
    scenarios: registration.scenarios,
    scenarioIds,
    strategyId: registration.strategyId,
  })
}

function validateStrategyRegistrations({ strategyRegistrations }) {
  if (!Array.isArray(strategyRegistrations)) {
    throw new TypeError("Scenario Runner host requires strategy registrations")
  }
  const registeredIds = new Set()
  const registeredKeys = new Set()
  for (const registration of strategyRegistrations) {
    validateStrategyRegistration({
      registration,
      registeredIds,
      registeredKeys,
    })
  }
}

function createScenarioGraphSnapshot({ scenario }) {
  if (scenario.graph === undefined) {
    return undefined
  }
  const graph = cloneAndFreeze(scenario.graph)
  validateScenarioGraph({ graph })
  return graph
}

function createScenarioInputMetadata({ scenario }) {
  const inputSchema = cloneAndFreeze(scenario.inputSchema)
  const sourceDefaultInput = scenario.defaultInput ?? scenario.input
  return {
    inputSchema,
    defaultInput: sourceDefaultInput === undefined
      ? undefined
      : cloneAndFreeze(sourceDefaultInput),
  }
}

function resolveScenarioReadiness({ scenario,
   inputSchema,
   adapterReadiness }) {
  const hasInputSchema = inputSchema !== undefined
  const schemaValid = hasInputSchema && isValidScenarioInputSchema({ schema: inputSchema })
  const scenarioRequestsExecution = scenario.executable === true &&
    scenario.executionStatus === "EXECUTABLE"
  const executable = scenarioRequestsExecution && schemaValid && adapterReadiness.executable
  const readinessReasons = [...(scenario.readinessReasons ?? [])]
  if (adapterReadiness.reason) {
    readinessReasons.push(adapterReadiness.reason)
  }
  if (scenarioRequestsExecution && !hasInputSchema) {
    readinessReasons.push("Executable scenarios require an input schema.")
  } else if (scenarioRequestsExecution && !schemaValid) {
    readinessReasons.push("Scenario input schema is invalid.")
  }
  return { executable,
     readinessReasons }
}

function createScenarioCatalogEntry({ scenario,
   adapterReadiness }) {
  const graph = createScenarioGraphSnapshot({ scenario })
  const { inputSchema,
     defaultInput } = createScenarioInputMetadata({ scenario })
  const { executable,
     readinessReasons } = resolveScenarioReadiness({
    scenario,
    inputSchema,
    adapterReadiness,
  })
  return Object.freeze({
    id: scenario.id,
    name: scenario.name,
    ...(scenario.nextScenarioId === undefined ? {} : { nextScenarioId: scenario.nextScenarioId }),
    ...(scenario.nextScenarioIds === undefined
      ? {}
      : { nextScenarioIds: cloneAndFreeze(scenario.nextScenarioIds) }),
    layer: scenario.layer,
    status: scenario.status,
    executionStatus: resolveExecutionStatus({
      executable,
      sourceStatus: scenario.executionStatus,
    }),
    executable,
    inputSchema,
    defaultInput,
    details: scenario.details === undefined ? undefined : cloneAndFreeze(scenario.details),
    given: scenario.given === undefined ? undefined : cloneAndFreeze(scenario.given),
    when: scenario.when === undefined ? undefined : cloneAndFreeze(scenario.when),
    then: scenario.then === undefined ? undefined : cloneAndFreeze(scenario.then),
    mustNot: scenario.mustNot === undefined ? undefined : cloneAndFreeze(scenario.mustNot),
    graph,
    readinessReasons: Object.freeze(readinessReasons),
  })
}

function createStrategyCatalogEntry({ registration,
   adapters }) {
  const strategyId = normalizeStrategyId({ strategyId: registration.strategyId })
  const matchingAdapters = adapters.filter((adapter) =>
    typeof adapter?.strategyId === "string" &&
    normalizeStrategyId({ strategyId: adapter.strategyId }) === strategyId)
  if (matchingAdapters.length > 1) {
    throw new TypeError(`Multiple Scenario Runner adapters registered for strategy: ${registration.strategyId}`)
  }
  const adapterReadiness = resolveAdapterReadiness({ adapter: matchingAdapters[0] })
  return Object.freeze({
    strategyId: registration.strategyId,
    strategyKey: registration.strategyKey,
    strategyName: registration.strategyName,
    scenarios: Object.freeze(registration.scenarios.map((scenario) =>
      createScenarioCatalogEntry({ scenario,
         adapterReadiness }))),
  })
}

function createCatalog({ adapters,
   strategyRegistrations }) {
  validateStrategyRegistrations({
    strategyRegistrations,
  })
  return Object.freeze(strategyRegistrations.map((registration) =>
    createStrategyCatalogEntry({
      registration,
      adapters,
    })))
}

function resolveStrategyRegistrations({ strategyRegistrations }) {
  if (strategyRegistrations === undefined) {
    throw new TypeError("Scenario Runner host requires canonical strategyRegistrations")
  }
  return Object.freeze(strategyRegistrations.map((registration) => {
    if (typeof registration?.strategyId !== "string" || !registration.strategyId.trim()) {
      return registration
    }
    return Object.freeze({
      ...registration,
      strategyId: normalizeStrategyId({ strategyId: registration.strategyId }),
    })
  }))
}

function bindScenarioDefinitionsToAdapters({ adapters,
   strategyRegistrations }) {
  return Object.freeze(adapters.map((adapter) => {
    const adapterStrategyId = normalizeStrategyId({ strategyId: adapter.strategyId })
    const registration = strategyRegistrations.find(
      ({ strategyId }) => normalizeStrategyId({ strategyId }) === adapterStrategyId,
    )
    if (!registration) {
      return adapter
    }
    return Object.freeze({
      ...adapter,
      strategyId: adapterStrategyId,
      execute: (request = {}) => {
        const scenarios = typeof registration.getScenarios === "function"
          ? registration.getScenarios()
          : registration.scenarios ?? []
        const catalogEntry = scenarios.find(
          (scenario) => scenario.id === request.scenarioId,
        )
        if (!catalogEntry) {
          throw new Error(
            `No scenario catalog entry is registered for ${adapter.strategyId}/${request.scenarioId}.`,
          )
        }
        const definition = catalogEntry.canonicalDefinition ?? catalogEntry
        return adapter.execute({
          ...request,
          definition,
          catalogEntry,
        })
      },
    })
  }))
}

function canExecuteCatalogScenario({
        catalog,
        strategyId,
        scenarioId,
      }) {
  const canonicalStrategyId = normalizeStrategyId({ strategyId })
  return catalog.some((strategy) => strategy.strategyId === canonicalStrategyId &&
    strategy.scenarios.some((scenario) =>
      scenario.id === scenarioId && scenario.executable === true))
}

function validateCatalogScenarioInput({
        catalog,
        strategyId,
        scenarioId,
        input,
      }) {
  const canonicalStrategyId = normalizeStrategyId({ strategyId })
  const strategy = catalog.find((item) => item.strategyId === canonicalStrategyId)
  const scenario = strategy?.scenarios.find((item) => item.id === scenarioId)
  if (!scenario?.inputSchema) {
    return {
      valid: false,
      errors: ["Scenario input schema is unavailable."],
    }
  }
  return validateScenarioInput({
    schema: scenario.inputSchema,
    input,
  })
}

function createRunner({ adapters,
   catalog,
   replayProvenance,
   eventBus }) {
  return createScenarioRunner({
    adapters,
    sourceRevision: replayProvenance.identity.sourceCommitSha,
    replayProvenance,
    canExecuteScenario: ({ strategyId,
       scenarioId }) =>
      canExecuteCatalogScenario({
        catalog,
        strategyId,
        scenarioId,
      }),
    validateScenarioInput: ({ strategyId,
       scenarioId,
       input }) =>
      validateCatalogScenarioInput({
        catalog,
        strategyId,
        scenarioId,
        input,
      }),
    timeoutMs: 30_000,
    maxStoredRuns: 100,
    onUpdate: (run) => publishScenarioRunUpdate({
      eventBus,
      run,
    }),
  })
}

export function createScenarioRunnerHost({
  eventBus,
  adapters = [],
  strategyRegistrations,
  sourceRevision = null,
  buildProvenance,
  buildProvenanceVerifier,
} = {}) {
  if (!Array.isArray(adapters)) {
    throw new TypeError("Scenario Runner host adapters must be an array")
  }
  const registeredAdapters = Object.freeze(adapters.map((adapter) =>
    Object.freeze({
      ...adapter,
      trustedOsSandboxVerified: isTrustedProcessScenarioAdapter({ adapter }) &&
        adapter.osSandboxVerified === true,
      trustedSimulationBoundaryVerified: isTrustedProcessScenarioAdapter({ adapter }) &&
        adapter.simulationBoundaryVerified === true,
    })))
  const resolvedRegistrations = resolveStrategyRegistrations({
    strategyRegistrations,
  })
  const scenarioAwareAdapters = bindScenarioDefinitionsToAdapters({
    adapters: registeredAdapters,
    strategyRegistrations: resolvedRegistrations,
  })
  const catalog = createCatalog({
    adapters: scenarioAwareAdapters,
    strategyRegistrations: resolvedRegistrations,
  })
  const replayProvenance = createScenarioReplayProvenance({
    sourceRevision,
    strategyRegistrations: resolvedRegistrations,
    buildProvenance,
    buildProvenanceVerifier,
  })
  const runner = createRunner({
    adapters: scenarioAwareAdapters,
    catalog,
    replayProvenance,
    eventBus,
  })
  return Object.freeze({
    runner,
    catalog,
  })
}
