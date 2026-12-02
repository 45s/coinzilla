import { posix } from "node:path"
import { resolveSourcePath } from "./source-reachability-discovery.js"
import { analyzeModules } from "./source-reachability-imports.js"

const isRelativeSpecifier = ({ specifier }) => (
  specifier === "." || specifier === ".." ||
  specifier.startsWith("./") || specifier.startsWith("../")
)
const isNodeBuiltin = ({ specifier }) => (
  specifier.startsWith("node:") ||
  ["assert", "buffer", "crypto", "events", "fs", "http", "https", "module", "os", "path", "process", "stream", "url", "util", "worker_threads"].includes(specifier)
)


function getPackageSpecifierParts({ specifier }) {
  const segments = specifier.split("/")
  const packageSegments = specifier.startsWith("@") ? segments.slice(0, 2) : segments.slice(0, 1)
  const packageName = packageSegments.join("/")
  return {
    packageName,
    subpath: specifier.slice(packageName.length),
  }
}

function resolveWorkspaceSpecifier({ specifier, packageByName, sourceFiles }) {
  const { packageName, subpath } = getPackageSpecifierParts({ specifier })
  const workspacePackage = packageByName.get(packageName)
  if (!workspacePackage) {
    return null
  }
  const { directory, manifest } = workspacePackage
  let target = manifest.main ? `./${manifest.main}` : null
  if (manifest.exports) {
    if (subpath && typeof manifest.exports === "object") {
      target = manifest.exports[`.${subpath}`]
    } else if (!subpath && typeof manifest.exports === "object" &&
      Object.hasOwn(manifest.exports, ".")) {
      target = manifest.exports["."]
    } else if (!subpath) {
      target = manifest.exports
    }
  }
  const candidates = collectExportTargets({ value: target })
  for (const candidate of candidates) {
    if (candidate.startsWith("./")) {
      const base = `${directory}/${candidate.slice(2)}`
      const resolved = resolveSourcePath({
        base,
        sourceFiles,
      })
      if (resolved) {
        return resolved
      }
    }
  }
  return null
}

function collectExportTargets({ value }) {
  if (typeof value === "string") {
    return [value]
  }
  if (!value || typeof value !== "object") {
    return []
  }
  return Object.values(value).flatMap((item) => collectExportTargets({ value: item }))
}

function resolveImport({ importer, specifier, sourceFiles, packageByName }) {
  if (isNodeBuiltin({ specifier })) {
    return null
  }
  if (isRelativeSpecifier({ specifier })) {
    const base = posix.normalize(posix.join(posix.dirname(importer), specifier))
    if (base === ".." || base.startsWith("../") || base.startsWith("/")) {
      return null
    }
    return resolveSourcePath({
      base,
      sourceFiles,
    })
  }
  return resolveWorkspaceSpecifier({
    specifier,
    packageByName,
    sourceFiles,
  })
}


function buildEdges({ modules, analyses, packageByName }) {
  const sourceFiles = modules.map(({ file }) => file)
  const edges = []
  for (const { file } of modules) {
    const analysis = analyses.get(file)
    for (const { specifier, kind } of analysis.imports) {
      const target = resolveImport({
        importer: file,
        specifier,
        sourceFiles,
        packageByName,
      })
      if (target) {
        edges.push({
          from: file,
          to: target,
          specifier,
          kind,
        })
      }
    }
  }
  return edges
}

function traceReachability({ entryPoints, edges }) {
  const adjacency = new Map()
  for (const edge of edges) {
    const targets = adjacency.get(edge.from) ?? []
    targets.push(edge.to)
    adjacency.set(edge.from, targets)
  }
  const roots = [...new Set(entryPoints.map(({ file }) => file).filter(Boolean))].sort()
  const reachable = new Set()
  const paths = new Map()
  const queue = roots.map((file) => ({
    file,
    path: [file],
  }))
  while (queue.length > 0) {
    const [current] = queue.splice(0, 1)
    if (reachable.has(current.file)) {
      continue
    }
    reachable.add(current.file)
    paths.set(current.file, current.path)
    for (const target of adjacency.get(current.file) ?? []) {
      if (!reachable.has(target)) {
        queue.push({
          file: target,
          path: [...current.path, target],
        })
      }
    }
  }
  return {
    reachable,
    paths,
  }
}

function collectUsedNamedImports({ modules, analyses, packageByName }) {
  const sourceFiles = modules.map(({ file }) => file)
  const usedImports = new Map()
  for (const { file } of modules) {
    const bindingImports = analyses.get(file).bindings.imports
    for (const imported of bindingImports) {
      const target = resolveImport({
        importer: file,
        specifier: imported.specifier,
        sourceFiles,
        packageByName,
      })
      if (target) {
        const names = usedImports.get(target) ?? new Set()
        names.add(imported.name)
        usedImports.set(target, names)
      }
    }
  }
  return usedImports
}

function collectIndirectlyConsumedModules({ modules, analyses, sourceFiles, packageByName }) {
  const dynamicallyLoadedModules = new Set()
  for (const { file } of modules) {
    const { imports } = analyses.get(file)
    for (const imported of imports) {
      if (imported.kind !== "dynamic-import" && imported.kind !== "require") {
        continue
      }
      const target = resolveImport({
        importer: file,
        specifier: imported.specifier,
        sourceFiles,
        packageByName,
      })
      if (target) {
        dynamicallyLoadedModules.add(target)
      }
    }
  }
  return dynamicallyLoadedModules
}

function collectConsumedEntryFiles({ entryPoints, edges }) {
  const consumedEntryFiles = new Set(entryPoints.map(({ file }) => file).filter(Boolean))
  const packageEntryFiles = new Set(entryPoints
    .filter(({ kind }) => kind === "package-main" || kind === "package-export")
    .map(({ file }) => file)
    .filter(Boolean))
  const reExports = new Map()
  for (const edge of edges) {
    if (edge.kind !== "re-export") {
      continue
    }
    const targets = reExports.get(edge.from) ?? []
    targets.push(edge.to)
    reExports.set(edge.from, targets)
  }
  const queue = [...packageEntryFiles]
  let nextIndex = 0
  while (nextIndex < queue.length) {
    const current = queue[nextIndex]
    nextIndex += 1
    for (const target of reExports.get(current) ?? []) {
      if (!packageEntryFiles.has(target)) {
        packageEntryFiles.add(target)
        consumedEntryFiles.add(target)
        queue.push(target)
      }
    }
  }
  return consumedEntryFiles
}

function collectUnusedNamedExports({ modules, analyses, usedImports, consumedEntryFiles, dynamicallyLoadedModules }) {
  const candidates = []
  for (const { file } of modules) {
    if (consumedEntryFiles.has(file) || dynamicallyLoadedModules.has(file)) {
      continue
    }
    const used = usedImports.get(file) ?? new Set()
    for (const name of analyses.get(file).bindings.exports) {
      if (!used.has(name)) {
        candidates.push({
          file,
          name,
          confidence: "static-imports-only",
          reason: "No matching named import was found in statically analyzed workspace sources.",
        })
      }
    }
  }
  return candidates
}
/**
 * Trace modules and static named-export use from discovered entry points.
 *
 * @param {{modules: Array<object>, entryPoints: Array<object>, packageByName: Map<string, object>, typescript: object|null}} options
 * @returns {object}
 */
export function createReachabilityAnalysis({ modules, testModules = [], entryPoints, packageByName, typescript }) {
  const { analyses, uncertainties } = analyzeModules({
    modules,
    typescript,
  })
  const { analyses: testAnalyses } = analyzeModules({
    modules: testModules,
    typescript,
  })
  const consumerAnalyses = new Map([...analyses, ...testAnalyses])
  const sourceFiles = modules.map(({ file }) => file)
  const edges = buildEdges({
    modules,
    analyses,
    packageByName,
  })
  const { reachable, paths } = traceReachability({
    entryPoints,
    edges,
  })
  const consumedEntryFiles = collectConsumedEntryFiles({
    entryPoints,
    edges,
  })
  const usedImports = collectUsedNamedImports({
    modules: [...modules, ...testModules],
    analyses: consumerAnalyses,
    packageByName,
  })
  const dynamicallyLoadedModules = collectIndirectlyConsumedModules({
    modules,
    analyses,
    sourceFiles,
    packageByName,
  })
  const unusedNamedExportCandidates = collectUnusedNamedExports({
    modules,
    analyses,
    usedImports,
    consumedEntryFiles,
    dynamicallyLoadedModules,
  })
  return {
    reachableModules: [...reachable].sort(),
    reachablePaths: Object.fromEntries(paths),
    unreachableCandidates: sourceFiles.filter((file) => !reachable.has(file)).sort(),
    unusedNamedExportCandidates,
    uncertainties,
    edgeCount: edges.length,
  }
}
