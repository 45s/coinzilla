import { extractModuleImports } from "./module-import-analysis.js"
import { createModuleDependencyGraph } from "./module-dependency-graph.js"

const normalizePath = (value) => value.replaceAll("\\", "/").replace(/\/$/, "")

const compareLayerRoots = (...args) => {
  const [left, right] = args
  return right.root.length - left.root.length
}

const compareViolations = (...args) => {
  const [left, right] = args
  return left.file.localeCompare(right.file) ||
    left.import.localeCompare(right.import) ||
    left.target.localeCompare(right.target)
}

const hasActiveDocumentedException = ({ exceptions, file, specifier, target, sourceLayer, targetLayer }) => {
  const today = new Date().toISOString().slice(0, 10)
  return exceptions.some((exception) =>
    exception && typeof exception === "object" &&
    exception.file === file &&
    exception.import === specifier &&
    exception.target === target &&
    exception.sourceLayer === sourceLayer &&
    exception.targetLayer === targetLayer &&
    typeof exception.owner === "string" &&
    typeof exception.reason === "string" &&
    typeof exception.trackingIssue === "string" &&
    typeof exception.expiresOn === "string" &&
    exception.expiresOn >= today,
  )
}

const findForbiddenExternalImportViolations = ({ modules, getLayer, forbiddenImportSpecifiers, exceptions }) => {
  const violations = []

  for (const module of modules) {
    const file = normalizePath(module.file)
    const sourceLayer = getLayer(file)
    const forbiddenSpecifiers = forbiddenImportSpecifiers[sourceLayer] ?? []
    if (!sourceLayer || forbiddenSpecifiers.length === 0) {
      continue
    }
    for (const { specifier } of extractModuleImports({
      file,
      source: module.source,
    })) {
      const forbiddenSpecifier = forbiddenSpecifiers.find((candidate) =>
        specifier === candidate || specifier.startsWith(`${candidate}/`),
      )
      if (!forbiddenSpecifier) {
        continue
      }
      if (hasActiveDocumentedException({
        exceptions,
        file,
        specifier,
        target: specifier,
        sourceLayer,
        targetLayer: "external",
      })) {
        continue
      }
      violations.push({
        file,
        import: specifier,
        target: specifier,
        sourceLayer,
        targetLayer: "external",
        rule: `${sourceLayer} must not import ${forbiddenSpecifier}`,
      })
    }
  }

  return violations
}

/**
 * Find statically-resolvable imports that cross a forbidden DDD layer boundary.
 *
 * @param {{
 *   modules: Array<{file: string, source: string}>,
 *   layerRoots: Record<string, string>,
 *   forbiddenDependencies: Record<string, string[]>,
 *   forbiddenImportSpecifiers?: Record<string, string[]>,
 *   exceptions?: Array<{file: string, import: string, target: string, sourceLayer: string, targetLayer: string, owner: string, reason: string, trackingIssue: string, expiresOn: string}>,
 * }} options
 * @returns {Array<{file: string, import: string, target: string, sourceLayer: string, targetLayer: string, rule: string}>}
 */
export function findDddLayerDependencyViolations({
  modules,
  layerRoots,
  forbiddenDependencies,
  forbiddenImportSpecifiers = {},
  exceptions = [],
}) {
  const normalizedRoots = Object.entries(layerRoots).flatMap(([layer, roots]) =>
    (Array.isArray(roots) ? roots : [roots]).map((root) => ({
      layer,
      root: normalizePath(root),
    })),
  )
  const getLayer = (file) => normalizedRoots
    .filter(({ root }) => file.startsWith(`${root}/`))
    .sort(compareLayerRoots)[0]?.layer

  const graph = createModuleDependencyGraph({ modules })
  const violations = findForbiddenExternalImportViolations({
    modules,
    getLayer,
    forbiddenImportSpecifiers,
    exceptions,
  })

  for (const edge of graph.edges) {
    const sourceLayer = getLayer(edge.from)
    const targetLayer = getLayer(edge.to)
    if (!sourceLayer || !targetLayer ||
        !forbiddenDependencies[sourceLayer]?.includes(targetLayer)) {
      continue
    }
    if (hasActiveDocumentedException({
      exceptions,
      file: edge.from,
      specifier: edge.specifier,
      target: edge.to,
      sourceLayer,
      targetLayer,
    })) {
      continue
    }
    violations.push({
      file: edge.from,
      import: edge.specifier,
      target: edge.to,
      sourceLayer,
      targetLayer,
      rule: `${sourceLayer} must not depend on ${targetLayer}`,
    })
  }

  return violations.sort(compareViolations)
}


const getStrategyOwner = ({ file, sourceRoot }) => {
  const prefix = `${normalizePath(sourceRoot)}/strategies/`
  if (!file.startsWith(prefix)) {
    return null
  }
  const segments = file.slice(prefix.length).split("/")
  if (segments[0] === "coin-grabber") {
    return segments.length > 1 ? `coin-grabber/${segments[1]}` : null
  }
  return segments[0] || null
}

const getStrategyLayer = ({ file, sourceRoot, owner }) => {
  if (!owner) {
    return null
  }
  const prefix = `${normalizePath(sourceRoot)}/strategies/${owner}/`
  if (!file.startsWith(prefix)) {
    return null
  }
  const layer = file.slice(prefix.length).split("/")[0] || null
  return layer === "index.js" ? "bootstrap" : layer
}

const getSharedLayer = ({ file, sourceRoot }) => {
  const prefix = `${normalizePath(sourceRoot)}/shared/`
  if (!file.startsWith(prefix)) {
    return null
  }
  const layer = file.slice(prefix.length).split("/")[0] || null
  return layer === "index.js" ? "bootstrap" : layer
}

const strategyLayerDependencies = {
  domain: ["domain"],
  application: ["domain", "application"],
  "use-cases": ["domain", "application", "use-cases"],
  infrastructure: ["domain", "application", "infrastructure"],
  bootstrap: ["domain", "application", "use-cases", "infrastructure", "bootstrap"],
}

const compareStrategyViolations = (...args) => {
  const [left, right] = args
  return left.file.localeCompare(right.file) ||
    left.import.localeCompare(right.import) ||
    left.target.localeCompare(right.target)
}

const getOwnedStrategyDependencyRule = ({
  sourceOwner,
  targetOwner,
  sourceLayer,
  targetLayer,
}) => {
  if (!sourceOwner || !targetOwner) {
    return null
  }
  if (sourceOwner !== targetOwner) {
    return `strategy ${sourceOwner} must not depend on strategy ${targetOwner}`
  }
  if (!strategyLayerDependencies[sourceLayer]?.includes(targetLayer)) {
    return `strategy ${sourceOwner} ${sourceLayer} must not depend on its ${targetLayer} layer`
  }
  return null
}

const getSharedDependencyRule = ({
  sourceSharedLayer,
  targetOwner,
  targetSharedLayer,
}) => {
  if (!sourceSharedLayer) {
    return null
  }
  if (targetOwner) {
    return `shared ${sourceSharedLayer} must not depend on strategy ${targetOwner}`
  }
  if (targetSharedLayer &&
    !strategyLayerDependencies[sourceSharedLayer]?.includes(targetSharedLayer)) {
    return `shared ${sourceSharedLayer} must not depend on shared ${targetSharedLayer}`
  }
  return null
}

const getStrategySharedDependencyRule = ({
  sourceOwner,
  sourceLayer,
  targetSharedLayer,
}) => {
  if (sourceOwner && targetSharedLayer &&
    !strategyLayerDependencies[sourceLayer]?.includes(targetSharedLayer)) {
    return `strategy ${sourceOwner} ${sourceLayer} must not depend on shared ${targetSharedLayer}`
  }
  return null
}

const getCompositionDependencyRule = ({ edge, sourceOwner, targetOwner, sourceRoot }) => {
  if (sourceOwner || !targetOwner) {
    return null
  }
  const normalizedSourceRoot = normalizePath(sourceRoot)
  const isRootComposition = edge.from === `${normalizedSourceRoot}/index.js`
  const isRootBootstrap = edge.from.startsWith(`${normalizedSourceRoot}/bootstrap/`)
  if (!isRootComposition && !isRootBootstrap) {
    return "only root composition and root bootstrap may import strategy public entrypoints"
  }
  const strategyEntry = `${normalizedSourceRoot}/strategies/${targetOwner}/index.js`
  return edge.to === strategyEntry
    ? null
    : `composition outside strategies must import ${targetOwner} through its public index.js`
}

const getStrategyBoundaryRule = (options) => {
  const rules = [
    getOwnedStrategyDependencyRule(options),
    getSharedDependencyRule(options),
    getStrategySharedDependencyRule(options),
    getCompositionDependencyRule(options),
  ]
  return rules.find(Boolean) ?? null
}

/**
 * Enforce strategy-first module ownership and inward dependencies.
 *
 * Strategy modules may depend on their own modules and shared contracts only.
 * Shared modules may not depend on strategy implementations. Composition roots
 * may depend on a strategy's public index, never its private implementation.
 *
 * @param {{
 *   modules: Array<{file: string, source: string}>,
 *   sourceRoot?: string,
 * }} options
 * @returns {Array<{file: string, import: string, target: string, rule: string}>}
 */
export function findStrategyBoundaryViolations({
  modules,
  sourceRoot = "apps/harvester/src",
}) {
  const normalizedSourceRoot = normalizePath(sourceRoot)
  const graph = createModuleDependencyGraph({ modules })
  const violations = []

  for (const edge of graph.edges) {
    const sourceOwner = getStrategyOwner({
      file: edge.from,
      sourceRoot: normalizedSourceRoot,
    })
    const targetOwner = getStrategyOwner({
      file: edge.to,
      sourceRoot: normalizedSourceRoot,
    })
    const sourceLayer = getStrategyLayer({
      file: edge.from,
      sourceRoot: normalizedSourceRoot,
      owner: sourceOwner,
    })
    const targetLayer = getStrategyLayer({
      file: edge.to,
      sourceRoot: normalizedSourceRoot,
      owner: targetOwner,
    })
    const sourceSharedLayer = getSharedLayer({
      file: edge.from,
      sourceRoot: normalizedSourceRoot,
    })
    const targetSharedLayer = getSharedLayer({
      file: edge.to,
      sourceRoot: normalizedSourceRoot,
    })
    const rule = getStrategyBoundaryRule({
      edge,
      sourceOwner,
      targetOwner,
      sourceLayer,
      targetLayer,
      sourceSharedLayer,
      targetSharedLayer,
      sourceRoot: normalizedSourceRoot,
    })

    if (rule) {
      violations.push({
        file: edge.from,
        import: edge.specifier,
        target: edge.to,
        rule,
      })
    }
  }

  return violations.sort(compareStrategyViolations)
}
