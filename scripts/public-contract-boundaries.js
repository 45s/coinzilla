import { extractModuleImports } from "./module-import-analysis.js"
import { createModuleDependencyGraph } from "./module-dependency-graph.js"
import { resolveRelativeModuleImport } from "./module-import-resolution.js"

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
export function findPrivateBoundedContextImportViolations({ modules, contexts, workspaces = [] }) {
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

  const workspaceByPackage = new Map(
    workspaces.map((workspace) => [workspace.package, workspace]),
  )
  const sourceFiles = graph.nodes
  for (const module of modules) {
    const file = normalizePath(module.file)
    const sourceContext = findOwner(file, contexts)
    if (!sourceContext) {
      continue
    }
    for (const { specifier } of extractModuleImports({ file, source: module.source })) {
      if (specifier.startsWith(".") &&
          (!specifier.match(/\.[a-z0-9]+$/i) || specifier.endsWith(".js")) &&
          !resolveRelativeModuleImport({
            importerPath: file,
            specifier,
            sourceFiles,
          })) {
        violations.push({
          file,
          import: specifier,
          target: "<unresolved relative import>",
          sourceContext: sourceContext.id,
          targetContext: "unknown",
          rule: `context ${sourceContext.id} contains an unresolved relative import that cannot be verified against ownership or public contracts`,
        })
        continue
      }
      const workspace = [...workspaceByPackage.values()]
        .find((candidate) => specifier === candidate.package ||
          specifier.startsWith(`${candidate.package}/`))
      if (!workspace || workspace.id === sourceContext.workspace) {
        continue
      }
      const targetContext = contexts.find((context) =>
        context.workspace === workspace.id)
      if (!targetContext) {
        continue
      }
      const subpath = specifier.slice(workspace.package.length).replace(/^\/+/, "")
      const expectedEntrypoints = subpath
        ? [
          `${workspace.path}/src/${subpath}.js`,
          `${workspace.path}/src/${subpath}/index.js`,
        ]
        : [`${workspace.path}/src/index.js`]
      const isPublic = expectedEntrypoints.some((entrypoint) =>
        targetContext.publicEntrypoints.includes(normalizePath(entrypoint)))
      if (isPublic) {
        continue
      }
      violations.push({
        file,
        import: specifier,
        target: expectedEntrypoints.join(" or "),
        sourceContext: sourceContext.id,
        targetContext: targetContext.id,
        rule: `context ${sourceContext.id} must import workspace ${workspace.package} through a declared public entrypoint`,
      })
    }
  }

  return violations.sort((left, right) =>
    left.file.localeCompare(right.file) ||
    left.import.localeCompare(right.import) ||
    left.target.localeCompare(right.target))
}
