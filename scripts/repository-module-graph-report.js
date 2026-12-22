import { collectRepositoryJavaScriptModules } from "./repository-module-discovery.js"
import { createModuleDependencyGraph } from "./module-dependency-graph.js"
import { findDependencyCycles } from "./module-dependency-cycles.js"

/**
 * Create a repository production-source dependency graph report.
 *
 * The report retains cycle evidence; assertNoDependencyCycles is the CI gate.
 *
 * @param {{repositoryRoot: string}} options
 * @returns {{mode: "enforced", moduleCount: number, relativeEdgeCount: number, cycles: string[][]}}
 */
export function createRepositoryModuleGraphReport({ repositoryRoot }) {
  const modules = collectRepositoryJavaScriptModules({
    repositoryRoot,
  })
  const graph = createModuleDependencyGraph({
    modules,
  })
  const cycles = findDependencyCycles(graph)

  return {
    mode: "enforced",
    moduleCount: graph.nodes.length,
    relativeEdgeCount: graph.edges.length,
    cycles,
  }
}

/**
 * Enforce an acyclic production module graph.
 *
 * @param {{cycles: string[][]}} options
 * @returns {void}
 * @throws {Error} When one or more production dependency cycles exist.
 */
export function assertNoDependencyCycles({ cycles } = {}) {
  if (!Array.isArray(cycles)) {
    throw new TypeError("Production dependency cycle results must be an array")
  }
  if (cycles.length === 0) {
    return
  }
  const evidence = cycles.map((component) => component.join(" -> ")).join("; ")
  throw new Error(`Production module dependency cycles are forbidden: ${evidence}`)
}
