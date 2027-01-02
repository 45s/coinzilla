import { extractModuleImports } from "./module-import-analysis.js"
import { createModuleDependencyGraph } from "./module-dependency-graph.js"
import { resolveRelativeModuleImport } from "./module-import-resolution.js"

const SCENARIO_RUNNER_TEST_SUPPORT_IMPORTS = new Set([
  "../../../test/scenarios/shared/scenario-runner-strategy-registrations.js",
  "../../../test/scenarios/shared/worker-adapters.js",
])

const normalizePath = (value) => value.replaceAll("\\", "/").replace(/\/$/, "")

const findOwner = ({ file, contexts }) => {
  let owner
  let ownerRootLength = -1
  for (const context of contexts) {
    for (const root of context.sourceRoots) {
      const normalizedRoot = normalizePath(root)
      const matches = file === normalizedRoot ||
        file.startsWith(`${normalizedRoot}/`)
      if (!matches || normalizedRoot.length <= ownerRootLength) {
        continue
      }
      owner = context
      ownerRootLength = normalizedRoot.length
    }
  }
  return owner
}

const createViolation = ({
  file,
  specifier,
  target,
  sourceContext,
  targetContext,
  rule,
}) => ({
  file,
  import: specifier,
  target,
  sourceContext: sourceContext.id,
  targetContext: targetContext.id,
  rule,
})

const findRelativeContextViolations = ({ graph, contexts }) => {
  const violations = []
  for (const edge of graph.edges) {
    const sourceContext = findOwner({
      file: edge.from,
      contexts,
    })
    const targetContext = findOwner({
      file: edge.to,
      contexts,
    })
    if (!sourceContext || !targetContext || sourceContext.id === targetContext.id) {
      continue
    }
    const publicEntrypoints = new Set(
      targetContext.publicEntrypoints.map(normalizePath),
    )
    if (publicEntrypoints.has(normalizePath(edge.to))) {
      continue
    }
    violations.push(createViolation({
      file: edge.from,
      specifier: edge.specifier,
      target: edge.to,
      sourceContext,
      targetContext,
      rule: `context ${sourceContext.id} must import context ${targetContext.id} through a declared public entrypoint`,
    }))
  }
  return violations
}

const findUnresolvedRelativeImportViolations = ({ modules, sourceFiles, contexts }) => {
  const violations = []
  for (const module of modules) {
    const file = normalizePath(module.file)
    const sourceContext = findOwner({
      file,
      contexts,
    })
    if (!sourceContext) {
      continue
    }
    const imports = extractModuleImports({
      file,
      source: module.source,
    })
    for (const { specifier } of imports) {
      if (SCENARIO_RUNNER_TEST_SUPPORT_IMPORTS.has(specifier)) {
        continue
      }
      const hasJavaScriptExtension = /\.js$/i.test(specifier)
      const hasAnyExtension = /\.[a-z0-9]+$/i.test(specifier)
      if (!specifier.startsWith(".") || (hasAnyExtension && !hasJavaScriptExtension)) {
        continue
      }
      const target = resolveRelativeModuleImport({
        importerPath: file,
        specifier,
        sourceFiles,
      })
      if (target) {
        continue
      }
      violations.push(createViolation({
        file,
        specifier,
        target: "<unresolved relative import>",
        sourceContext,
        targetContext: { id: "unknown" },
        rule: `context ${sourceContext.id} contains an unresolved relative import that cannot be verified against ownership or public contracts`,
      }))
    }
  }
  return violations
}

const findWorkspaceForSpecifier = ({ specifier, workspaces }) => workspaces.find((workspace) =>
  specifier === workspace.package ||
  specifier.startsWith(`${workspace.package}/`))

const getExpectedWorkspaceEntrypoints = ({ specifier, workspace }) => {
  const subpath = specifier.slice(workspace.package.length).replace(/^\/+/, "")
  if (!subpath) {
    return [`${workspace.path}/src/index.js`]
  }
  const modulePath = `${workspace.path}/src/${subpath}`
  if (/\\.js$/i.test(modulePath)) {
    return [modulePath]
  }
  return [
    `${modulePath}.js`,
    `${modulePath}/index.js`,
  ]
}

const resolveWorkspaceImportTarget = ({ expectedEntrypoints, availableFiles, contexts }) => {
  const target = expectedEntrypoints.find((entrypoint) =>
    availableFiles.has(entrypoint))
  return {
    target,
    targetContext: target
      ? findOwner({
          file: target,
          contexts,
        })
      : undefined,
  }
}

const createWorkspaceImportViolation = ({
  file,
  specifier,
  expectedEntrypoints,
  sourceContext,
  target,
  targetContext,
  workspace,
}) => createViolation({
  file,
  specifier,
  target: target ?? expectedEntrypoints.join(" or "),
  sourceContext,
  targetContext: targetContext ?? { id: "unknown" },
  rule: target
    ? `context ${sourceContext.id} must import workspace ${workspace.package} through a declared public entrypoint`
    : `context ${sourceContext.id} contains an unresolved workspace import that cannot be verified against public contracts`,
})

const findWorkspacePackageImportViolations = ({
  modules,
  contexts,
  workspaces,
  sourceFiles,
}) => {
  const violations = []
  const availableFiles = new Set(sourceFiles.map(normalizePath))
  for (const module of modules) {
    const file = normalizePath(module.file)
    const sourceContext = findOwner({
      file,
      contexts,
    })
    if (!sourceContext) {
      continue
    }
    const imports = extractModuleImports({
      file,
      source: module.source,
    })
    for (const { specifier } of imports) {
      const workspace = findWorkspaceForSpecifier({
        specifier,
        workspaces,
      })
      if (!workspace) {
        continue
      }
      const expectedEntrypoints = getExpectedWorkspaceEntrypoints({
        specifier,
        workspace,
      }).map(normalizePath)
      const targetDetails = resolveWorkspaceImportTarget({
        expectedEntrypoints,
        availableFiles,
        contexts,
      })
      const { target, targetContext } = targetDetails
      if (target && targetContext?.id === sourceContext.id) {
        continue
      }
      if (target && targetContext?.publicEntrypoints.map(normalizePath).includes(target)) {
        continue
      }
      violations.push(createWorkspaceImportViolation({
        file,
        specifier,
        expectedEntrypoints,
        sourceContext,
        target,
        targetContext,
        workspace,
      }))
    }
  }
  return violations
}

const compareViolations = (...args) => {
  const [left, right] = args
  return left.file.localeCompare(right.file) ||
    left.import.localeCompare(right.import) ||
    left.target.localeCompare(right.target)
}

/**
 * Reject imports crossing bounded-context ownership unless the resolved target
 * is explicitly declared as a public entrypoint by its owning context.
 *
 * Contexts must provide id, sourceRoots and publicEntrypoints repository paths.
 */
export function findPrivateBoundedContextImportViolations({
  modules,
  contexts,
  workspaces = [],
}) {
  const graph = createModuleDependencyGraph({ modules })
  const violations = [
    ...findRelativeContextViolations({
      graph,
      contexts,
    }),
    ...findUnresolvedRelativeImportViolations({
      modules,
      sourceFiles: graph.nodes,
      contexts,
    }),
    ...findWorkspacePackageImportViolations({
      modules,
      contexts,
      workspaces,
      sourceFiles: graph.nodes,
    }),
  ]
  return violations.sort(compareViolations)
}
