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
 * }} options
 * @returns {Array<{file: string, import: string, target: string, sourceLayer: string, targetLayer: string, rule: string}>}
 */
export function findDddLayerDependencyViolations({
  modules,
  layerRoots,
  forbiddenDependencies,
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
