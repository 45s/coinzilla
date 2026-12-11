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

/**
 * Find statically-resolvable imports that cross a forbidden DDD layer boundary.
 *
 * @param {{
 *   modules: Array<{file: string, source: string}>,
 *   layerRoots: Record<string, string>,
 *   forbiddenDependencies: Record<string, string[]>,
 *   forbiddenImportSpecifiers?: Record<string, string[]>,
 * }} options
 * @returns {Array<{file: string, import: string, target: string, sourceLayer: string, targetLayer: string, rule: string}>}
 */
export function findDddLayerDependencyViolations({
  modules,
  layerRoots,
  forbiddenDependencies,
  forbiddenImportSpecifiers = {},
}) {
  const normalizedRoots = Object.entries(layerRoots).map(([layer, root]) => ({
    layer,
    root: normalizePath(root),
  }))
  const getLayer = (file) => normalizedRoots
    .filter(({ root }) => file.startsWith(`${root}/`))
    .sort(compareLayerRoots)[0]?.layer

  const graph = createModuleDependencyGraph({ modules })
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
      if (forbiddenSpecifier) {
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
  }

  for (const edge of graph.edges) {
    const sourceLayer = getLayer(edge.from)
    const targetLayer = getLayer(edge.to)
    if (!sourceLayer || !targetLayer ||
        !forbiddenDependencies[sourceLayer]?.includes(targetLayer)) {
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


const getStrategyOwner = (file, sourceRoot) => {
  const prefix = `${normalizePath(sourceRoot)}/strategies/`
  if (!file.startsWith(prefix)) return null
  const segments = file.slice(prefix.length).split("/")
  if (segments[0] === "coin-grabber") {
    return segments.length > 1 ? `coin-grabber/${segments[1]}` : null
  }
  return segments[0] || null
}

const getStrategyLayer = (file, sourceRoot) => {
  const owner = getStrategyOwner(file, sourceRoot)
  if (!owner) return null
  const prefix = `${normalizePath(sourceRoot)}/strategies/${owner}/`
  if (!file.startsWith(prefix)) return null
  const layer = file.slice(prefix.length).split("/")[0] || null
  return layer === "index.js" ? "bootstrap" : layer
}

const getSharedLayer = (file, sourceRoot) => {
  const prefix = `${normalizePath(sourceRoot)}/shared/`
  if (!file.startsWith(prefix)) return null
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
    const sourceOwner = getStrategyOwner(edge.from, normalizedSourceRoot)
    const targetOwner = getStrategyOwner(edge.to, normalizedSourceRoot)
    const sourceLayer = getStrategyLayer(edge.from, normalizedSourceRoot)
    const targetLayer = getStrategyLayer(edge.to, normalizedSourceRoot)
    const sourceSharedLayer = getSharedLayer(edge.from, normalizedSourceRoot)
    const targetSharedLayer = getSharedLayer(edge.to, normalizedSourceRoot)
    let rule = null

    if (sourceOwner && targetOwner && sourceOwner !== targetOwner) {
      rule = `strategy ${sourceOwner} must not depend on strategy ${targetOwner}`
    } else if (sourceSharedLayer && targetOwner) {
      rule = `shared ${sourceSharedLayer} must not depend on strategy ${targetOwner}`
    } else if (sourceOwner && targetSharedLayer &&
      !strategyLayerDependencies[sourceLayer]?.includes(targetSharedLayer)) {
      rule = `strategy ${sourceOwner} ${sourceLayer} must not depend on shared ${targetSharedLayer}`
    } else if (sourceOwner && targetOwner === sourceOwner &&
      !strategyLayerDependencies[sourceLayer]?.includes(targetLayer)) {
      rule = `strategy ${sourceOwner} ${sourceLayer} must not depend on its ${targetLayer} layer`
    } else if (sourceSharedLayer && targetOwner &&
      !strategyLayerDependencies[sourceSharedLayer]?.includes("domain")) {
      rule = `shared ${sourceSharedLayer} must not depend on strategy ${targetOwner}`
    } else if (sourceSharedLayer && targetSharedLayer &&
      !strategyLayerDependencies[sourceSharedLayer]?.includes(targetSharedLayer)) {
      rule = `shared ${sourceSharedLayer} must not depend on shared ${targetSharedLayer}`
    } else if (!sourceOwner && !sourceSharedLayer && targetOwner) {
      const strategyEntry = `${normalizedSourceRoot}/strategies/${targetOwner}/index.js`
      if (edge.to !== strategyEntry) {
        rule = `composition outside strategies must import ${targetOwner} through its public index.js`
      }
    }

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
