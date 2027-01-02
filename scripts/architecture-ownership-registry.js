import { existsSync, readFileSync, statSync } from "node:fs"
import { join, resolve, sep } from "node:path"

const isNonEmptyString = (value) => typeof value === "string" && value.trim().length > 0
const isStringArray = (value) => Array.isArray(value) && value.length > 0 && value.every(isNonEmptyString)
const isRepositoryPath = (value) => (
  isNonEmptyString(value) &&
  !value.startsWith("/") &&
  !value.split(/[\\/]/).includes("..")
)

const validateUniqueIds = ({ entries, label, errors }) => {
  const seen = new Set()
  for (const entry of entries) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      errors.push(`${label} entry must be an object`)
      continue
    }
    if (!isNonEmptyString(entry.id)) {
      errors.push(`${label} entry is missing a non-empty id`)
      continue
    }
    if (seen.has(entry.id)) {
      errors.push(`${label} id is duplicated: ${entry.id}`)
    }
    seen.add(entry.id)
  }
}

const validatePaths = ({ paths, root, owner, field, errors }) => {
  if (!isStringArray(paths)) {
    errors.push(`${owner} must declare a non-empty ${field} array`)
    return
  }
  for (const path of paths) {
    if (!isRepositoryPath(path)) {
      errors.push(`${owner} has an invalid repository-relative ${field} path: ${path}`)
      continue
    }
    const absolutePath = resolve(root, path)
    if (absolutePath !== root && !absolutePath.startsWith(`${root}${sep}`)) {
      errors.push(`${owner} ${field} path escapes the repository: ${path}`)
      continue
    }
    if (!existsSync(absolutePath)) {
      errors.push(`${owner} references missing ${field} path: ${path}`)
    }
  }
}

const validateWorkspaceVerificationScripts = ({ workspace, scripts, errors }) => {
  const commands = Array.isArray(workspace.verification) ? workspace.verification : []
  for (const command of commands) {
    if (!isNonEmptyString(command)) {
      continue
    }
    const match = command.match(/^pnpm --filter (\S+) ([\w:-]+)$/)
    if (match?.[1] === workspace.package && !scripts[match[2]]) {
      errors.push(
        `Workspace ${workspace.id} verification command references missing script: ${match[2]}`,
      )
    }
  }
}

const validateWorkspaceManifest = ({ workspace, root, errors }) => {
  if (!isRepositoryPath(workspace.path)) {
    return
  }
  const manifestPath = join(root, workspace.path, "package.json")
  if (!existsSync(manifestPath)) {
    return
  }
  try {
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"))
    if (manifest.name !== workspace.package) {
      errors.push(
        `Workspace ${workspace.id} package mismatch: registry declares ${workspace.package}, manifest declares ${manifest.name ?? "<missing>"}`,
      )
    }
    validateWorkspaceVerificationScripts({
      workspace,
      scripts: manifest.scripts ?? {},
      errors,
    })
  } catch (error) {
    errors.push(`Workspace ${workspace.id} package manifest is not valid JSON: ${error.message}`)
  }
}

const validateWorkspaceEntries = ({ registry, root, errors }) => {
  const workspaceIds = new Set()
  const workspaceById = new Map()
  const workspacePackages = new Set()
  for (const workspace of registry.workspaces) {
    if (!workspace || typeof workspace !== "object" || Array.isArray(workspace)) {
      errors.push("Workspace entry must be an object")
      continue
    }
    workspaceIds.add(workspace.id)
    workspaceById.set(workspace.id, workspace)
    if (!isNonEmptyString(workspace.package) || workspacePackages.has(workspace.package)) {
      errors.push(`Workspace ${workspace.id ?? "<unknown>"} has a missing or duplicate package name`)
    }
    workspacePackages.add(workspace.package)
    validatePaths({
      paths: [workspace.path, `${workspace.path}/package.json`],
      root,
      owner: `Workspace ${workspace.id ?? "<unknown>"}`,
      field: "workspace",
      errors,
    })
    if (isStringArray(workspace.documentation)) {
      validatePaths({
        paths: workspace.documentation,
        root,
        owner: `Workspace ${workspace.id}`,
        field: "documentation",
        errors,
      })
    } else {
      errors.push(`Workspace ${workspace.id ?? "<unknown>"} must declare documentation entrypoints`)
    }
    if (!isStringArray(workspace.verification)) {
      errors.push(`Workspace ${workspace.id ?? "<unknown>"} must declare verification commands`)
    }
    validateWorkspaceManifest({
      workspace,
      root,
      errors,
    })
  }
  return {
    workspaceIds,
    workspaceById,
  }
}

const validateLayerDependencies = ({ policy, layerNames, label, errors }) => {
  for (const [layer, dependencies] of Object.entries(policy.forbiddenDependencies ?? {})) {
    const hasUnknownDependency = Array.isArray(dependencies) &&
      dependencies.some((dependency) => !layerNames.has(dependency))
    if (!layerNames.has(layer) || !Array.isArray(dependencies) || hasUnknownDependency) {
      errors.push(`${label} has invalid forbiddenDependencies for layer: ${layer}`)
    }
  }
}

const isValidHarvesterException = ({ exception, contextIds, layerNames, today }) => {
  const parsedExpiry = Date.parse(exception.expiresOn)
  const validExpiry = /^\d{4}-\d{2}-\d{2}$/.test(exception.expiresOn ?? "") &&
    !Number.isNaN(parsedExpiry) &&
    new Date(parsedExpiry).toISOString().slice(0, 10) === exception.expiresOn &&
    exception.expiresOn >= today
  const validIssue = /^(?:#\d+|https:\/\/github\.com\/[^/]+\/[^/]+\/issues\/\d+)$/.test(
    exception.trackingIssue ?? "",
  )
  return contextIds.has(exception.owner) &&
    isNonEmptyString(exception.reason) &&
    validIssue &&
    isNonEmptyString(exception.import) &&
    isNonEmptyString(exception.target) &&
    layerNames.has(exception.sourceLayer) &&
    (layerNames.has(exception.targetLayer) || exception.targetLayer === "external") &&
    validExpiry
}

const validateHarvesterExceptions = ({ policy, root, contextIds, layerNames, errors }) => {
  if (!Array.isArray(policy.exceptions)) {
    errors.push("Harvester architecture policy exceptions must be an array")
    return
  }
  const today = new Date().toISOString().slice(0, 10)
  for (const exception of policy.exceptions) {
    if (!exception || typeof exception !== "object" || Array.isArray(exception)) {
      errors.push("Harvester architecture exception must be an object")
      continue
    }
    validatePaths({
      paths: [exception.file],
      root,
      owner: "Harvester architecture exception",
      field: "file",
      errors,
    })
    if (!isValidHarvesterException({
      exception,
      contextIds,
      layerNames,
      today,
    })) {
      errors.push(
        `Harvester architecture exception for ${exception.file ?? "<unknown>"} must include a known owner, exact edge, rationale, tracking issue and non-expired ISO expiry date`,
      )
    }
  }
}

const validateHarvesterPolicy = ({ registry, root, contextIds, errors }) => {
  const policy = registry.architecturePolicies?.harvester
  if (!policy) {
    errors.push("Architecture ownership registry must declare Harvester DDD architecture policy")
    return
  }
  validatePaths({
    paths: [policy.sourceRoot],
    root,
    owner: "Harvester architecture policy",
    field: "sourceRoot",
    errors,
  })
  const { layerRoots } = policy
  if (!layerRoots || typeof layerRoots !== "object" || Array.isArray(layerRoots)) {
    errors.push("Harvester architecture policy must declare layerRoots")
    return
  }
  const layerNames = new Set(Object.keys(layerRoots))
  for (const [layer, roots] of Object.entries(layerRoots)) {
    validatePaths({
      paths: roots,
      root,
      owner: `Harvester architecture layer ${layer}`,
      field: "layerRoots",
      errors,
    })
  }
  validateLayerDependencies({
    policy,
    layerNames,
    label: "Harvester architecture policy",
    errors,
  })
  validateHarvesterExceptions({
    policy,
    root,
    contextIds,
    layerNames,
    errors,
  })
  for (const [layer, imports] of Object.entries(policy.forbiddenImportSpecifiers ?? {})) {
    if (!layerNames.has(layer) || !isStringArray(imports)) {
      errors.push(`Harvester architecture policy has invalid forbiddenImportSpecifiers for layer: ${layer}`)
    }
  }
}

const validateSystemUiLayers = ({ policy, errors }) => {
  if (!isStringArray(policy.layers)) {
    errors.push("System UI architecture policy must declare a non-empty layers array")
  }
  const layerNames = new Set(Array.isArray(policy.layers) ? policy.layers : [])
  const requiredLayers = ["presentation", "domain", "application"]
  if (!requiredLayers.every((layer) => layerNames.has(layer))) {
    errors.push("System UI architecture policy must describe domain, application and presentation layers")
  }
  return layerNames
}

const validateSystemUiDirectoryNames = ({ policy, layerNames, errors }) => {
  if (!policy.layerDirectoryNames || typeof policy.layerDirectoryNames !== "object") {
    errors.push("System UI architecture policy must declare layerDirectoryNames")
    return
  }
  for (const [layer, names] of Object.entries(policy.layerDirectoryNames)) {
    if (!layerNames.has(layer) || !isStringArray(names)) {
      errors.push(`System UI architecture policy has invalid layerDirectoryNames for layer: ${layer}`)
    }
  }
}

const validateSystemUiFrameworkLayers = ({ policy, layerNames, errors }) => {
  const fields = [
    "frameworkIndependentLayers",
    "frameworkPackagePrefixes",
    "runtimeGlobals",
    "presentationRuntimeGlobals",
  ]
  for (const field of fields) {
    if (!isStringArray(policy[field])) {
      errors.push(`System UI architecture policy must declare ${field}`)
    }
  }
  const frameworkIndependentLayers = Array.isArray(policy.frameworkIndependentLayers)
    ? policy.frameworkIndependentLayers
    : []
  for (const layer of frameworkIndependentLayers) {
    if (!layerNames.has(layer)) {
      errors.push(`System UI framework-independent layer is not declared: ${layer}`)
    }
  }
}

const validateSystemUiPolicy = ({ registry, root, errors }) => {
  const policy = registry.architecturePolicies?.systemUi
  if (!policy) {
    errors.push("Architecture ownership registry must declare System UI architecture policy")
    return
  }
  validatePaths({
    paths: [policy.sourceRoot, policy.featureRoot],
    root,
    owner: "System UI architecture policy",
    field: "sourceRoot",
    errors,
  })
  const layerNames = validateSystemUiLayers({
    policy,
    errors,
  })
  validateSystemUiDirectoryNames({
    policy,
    layerNames,
    errors,
  })
  validateSystemUiFrameworkLayers({
    policy,
    layerNames,
    errors,
  })
  validateLayerDependencies({
    policy,
    layerNames,
    label: "System UI architecture policy",
    errors,
  })
}

const validateFunctionalTestCatalog = ({ registry, root, errors }) => {
  const catalog = registry.functionalTestCatalog
  const paths = [catalog?.scenarioCatalog, catalog?.harvesterDomainInventory]
  if (!paths.every(isRepositoryPath)) {
    errors.push("Architecture ownership registry must link the scenario catalog and Harvester domain test inventory")
    return
  }
  validatePaths({
    paths,
    root,
    owner: "Functional test catalog",
    field: "documentation",
    errors,
  })
}

const validateFunctionalTestFiles = ({ requirement, root, errors }) => {
  const testPaths = Array.isArray(requirement.tests) ? requirement.tests : []
  for (const testPath of testPaths) {
    if (!isRepositoryPath(testPath)) {
      continue
    }
    const absoluteTestPath = resolve(root, testPath)
    if (existsSync(absoluteTestPath) && !statSync(absoluteTestPath).isFile()) {
      errors.push(`Functional requirement ${requirement.id} test reference is not a file: ${testPath}`)
    }
  }
}

const validateFunctionalRequirements = ({ registry, root, contextIds, errors }) => {
  const requirements = registry.functionalRequirements
  if (!Array.isArray(requirements) || requirements.length === 0) {
    errors.push("Architecture ownership registry must map functional requirements to owners, source and tests")
    return
  }
  validateUniqueIds({
    entries: requirements,
    label: "Functional requirement",
    errors,
  })
  for (const requirement of requirements) {
    if (!requirement || typeof requirement !== "object" || Array.isArray(requirement)) {
      errors.push("Functional requirement entry must be an object")
      continue
    }
    if (!contextIds.has(requirement.owner)) {
      errors.push(`Functional requirement ${requirement.id ?? "<unknown>"} references unknown owner: ${requirement.owner}`)
    }
    if (!isNonEmptyString(requirement.requirement)) {
      errors.push(`Functional requirement ${requirement.id ?? "<unknown>"} must describe observable behavior`)
    }
    validatePaths({
      paths: requirement.source,
      root,
      owner: `Functional requirement ${requirement.id}`,
      field: "source",
      errors,
    })
    validatePaths({
      paths: requirement.tests,
      root,
      owner: `Functional requirement ${requirement.id}`,
      field: "tests",
      errors,
    })
    validatePaths({
      paths: requirement.documentation,
      root,
      owner: `Functional requirement ${requirement.id}`,
      field: "documentation",
      errors,
    })
    validateFunctionalTestFiles({
      requirement,
      root,
      errors,
    })
    if (!isStringArray(requirement.verification)) {
      errors.push(`Functional requirement ${requirement.id} must declare verification commands`)
    }
  }
}

const validateContextSourceOwnership = ({ context, workspaceById, sourceRootOwners, errors }) => {
  const workspace = workspaceById.get(context.workspace)
  const roots = Array.isArray(context.sourceRoots) ? context.sourceRoots : []
  for (const sourceRoot of roots) {
    if (!isRepositoryPath(sourceRoot)) {
      continue
    }
    if (workspace && !sourceRoot.startsWith(`${workspace.path}/`)) {
      errors.push(`Context ${context.id} source root is outside owning workspace ${context.workspace}: ${sourceRoot}`)
    }
    const previousOwner = sourceRootOwners.get(sourceRoot)
    if (previousOwner) {
      errors.push(`Source root ${sourceRoot} is owned by both ${previousOwner} and ${context.id}`)
    } else {
      sourceRootOwners.set(sourceRoot, context.id)
    }
  }
}

const validateContextPublicEntrypoints = ({ context, root, errors, publicEntrypointOwners }) => {
  const { id, publicEntrypoints, sourceRoots } = context
  if (!Array.isArray(publicEntrypoints)) {
    errors.push(`Context ${id} must declare publicEntrypoints as an array`)
    return
  }
  for (const entrypoint of publicEntrypoints) {
    if (!isRepositoryPath(entrypoint)) {
      errors.push(`Context ${id} has an invalid public entrypoint path: ${entrypoint}`)
      continue
    }
    const isOwned = sourceRoots.some((sourceRoot) =>
      entrypoint.startsWith(`${sourceRoot}/`))
    const existingOwner = publicEntrypointOwners.get(entrypoint)
    if (existingOwner && existingOwner !== id) {
      errors.push(`Public entrypoint ${entrypoint} is owned by both ${existingOwner} and ${id}`)
    } else {
      publicEntrypointOwners.set(entrypoint, id)
    }
    if (!isOwned) {
      errors.push(`Context ${id} public entrypoint is outside its source roots: ${entrypoint}`)
    }
    const absoluteEntrypoint = resolve(root, entrypoint)
    if (!existsSync(absoluteEntrypoint) || !statSync(absoluteEntrypoint).isFile()) {
      errors.push(`Context ${id} references missing public entrypoint: ${entrypoint}`)
    }
  }
}

const validateContextDocumentationAndTests = ({ context, root, errors }) => {
  for (const field of ["documentation", "tests"]) {
    validatePaths({
      paths: context[field],
      root,
      owner: `Context ${context.id}`,
      field,
      errors,
    })
  }
}

const validateContextEntries = ({ registry, root, workspaceIds, workspaceById, errors }) => {
  const contextIds = new Set()
  const publicEntrypointOwners = new Map()
  const contextWorkspaces = new Set()
  const sourceRootOwners = new Map()
  for (const context of registry.contexts) {
    if (!context || typeof context !== "object" || Array.isArray(context)) {
      errors.push("Context entry must be an object")
      continue
    }
    contextIds.add(context.id)
    contextWorkspaces.add(context.workspace)
    if (!workspaceIds.has(context.workspace)) {
      errors.push(`Context ${context.id} references unknown workspace: ${context.workspace}`)
    }
    validatePaths({
      paths: context.sourceRoots,
      root,
      owner: `Context ${context.id}`,
      field: "sourceRoots",
      errors,
    })
    validateContextSourceOwnership({
      context,
      workspaceById,
      sourceRootOwners,
      errors,
    })
    validateContextDocumentationAndTests({
      context,
      root,
      errors,
    })
    for (const field of ["publicContracts", "verification"]) {
      if (!isStringArray(context[field])) {
        errors.push(`Context ${context.id} must declare a non-empty ${field} array`)
      }
    }
    validateContextPublicEntrypoints({
      context,
      root,
      errors,
      publicEntrypointOwners,
    })
  }
  for (const workspaceId of workspaceIds) {
    if (!contextWorkspaces.has(workspaceId)) {
      errors.push(`Workspace ${workspaceId} has no source-owning context`)
    }
  }
  return contextIds
}

const readRegistry = ({ absoluteRegistryPath }) => {
  try {
    const registry = JSON.parse(readFileSync(absoluteRegistryPath, "utf8"))
    return registry && typeof registry === "object" && !Array.isArray(registry)
      ? registry
      : null
  } catch {
    return null
  }
}

const validateRegistryHeader = ({ registry, errors }) => {
  if (registry.version !== 1) {
    errors.push("Architecture ownership registry version must be 1")
  }
  if (!Array.isArray(registry.workspaces) || registry.workspaces.length === 0) {
    errors.push("Architecture ownership registry must declare workspaces")
    return false
  }
  if (!Array.isArray(registry.contexts) || registry.contexts.length === 0) {
    errors.push("Architecture ownership registry must declare bounded contexts")
    return false
  }
  return true
}

/**
 * Validate the architecture ownership registry against the checked-out source tree.
 * @param {{root: string, registryPath?: string}} options
 * @returns {string[]} Deterministic actionable validation errors.
 */
const validateRegistryContents = ({ registry, root, errors }) => {
  validateUniqueIds({
    entries: registry.workspaces,
    label: "Workspace",
    errors,
  })
  validateUniqueIds({
    entries: registry.contexts,
    label: "Context",
    errors,
  })
  const { workspaceIds, workspaceById } = validateWorkspaceEntries({
    registry,
    root,
    errors,
  })
  const contextIds = validateContextEntries({
    registry,
    root,
    workspaceIds,
    workspaceById,
    errors,
  })
  validateHarvesterPolicy({
    registry,
    root,
    contextIds,
    errors,
  })
  validateSystemUiPolicy({
    registry,
    root,
    errors,
  })
  validateFunctionalTestCatalog({
    registry,
    root,
    errors,
  })
  validateFunctionalRequirements({
    registry,
    root,
    contextIds,
    errors,
  })
}

/**
 * Validate the architecture ownership registry against the checked-out source tree.
 * @param {{root: string, registryPath?: string}} options
 * @returns {string[]} Deterministic actionable validation errors.
 */
export function findArchitectureRegistryViolations({ root, registryPath = "architecture/ownership-registry.json" }) {
  const absoluteRoot = resolve(root)
  const absoluteRegistryPath = resolve(absoluteRoot, registryPath)
  if (!existsSync(absoluteRegistryPath)) {
    return [`Architecture ownership registry is missing: ${registryPath}`]
  }
  const registry = readRegistry({
    absoluteRegistryPath,
  })
  if (!registry) {
    return ["Architecture ownership registry is not a valid JSON object"]
  }
  const errors = []
  if (!validateRegistryHeader({
    registry,
    errors,
  })) {
    return errors
  }
  validateRegistryContents({
    registry,
    root: absoluteRoot,
    errors,
  })
  return [...new Set(errors)].sort()
}

