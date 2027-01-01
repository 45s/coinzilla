import { createModuleDependencyGraph } from "./module-dependency-graph.js"

const normalizePath = (value) => value.replaceAll("\\", "/").replace(/\/$/, "")

const findOwner = (file, contexts) => contexts
  .filter((context) => context.sourceRoots.some((root) => {
    const normalizedRoot = normalizePath(root)
    return file === normalizedRoot || file.startsWith(`${normalizedRoot}/`)
  }))
  .sort((left, right) => {
    const leftLength = Math.max(...left.sourceRoots.map((root) => normalizePath(root).length))
    const rightLength = Math.max(...right.sourceRoots.map((root) => normalizePath(root).length))
    return rightLength - leftLength
  })[0]

/**
 * Reject imports crossing bounded-context ownership unless the resolved target
 * is explicitly declared as a public entrypoint by its owning context.
 *
 * Contexts must provide id, sourceRoots and publicEntrypoints repository paths.
 */
export function findPrivateBoundedContextImportViolations({ modules, contexts }) {
  const graph = createModuleDependencyGraph({ modules })
  const violations = []

  for (const edge of graph.edges) {
    const sourceContext = findOwner(edge.from, contexts)
    const targetContext = findOwner(edge.to, contexts)
    if (!sourceContext || !targetContext || sourceContext.id === targetContext.id) {
      continue
    }
    const publicEntrypoints = new Set(
      targetContext.publicEntrypoints.map(normalizePath),
    )
    if (publicEntrypoints.has(normalizePath(edge.to))) {
      continue
    }
    violations.push({
      file: edge.from,
      import: edge.specifier,
      target: edge.to,
      sourceContext: sourceContext.id,
      targetContext: targetContext.id,
      rule: `context ${sourceContext.id} must import context ${targetContext.id} through a declared public entrypoint`,
    })
  }

  return violations.sort((left, right) =>
    left.file.localeCompare(right.file) ||
    left.import.localeCompare(right.import) ||
    left.target.localeCompare(right.target))
}
