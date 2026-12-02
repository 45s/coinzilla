import { Linter } from "eslint"
import { posix } from "node:path"

import { extractModuleImports } from "./module-import-analysis.js"
import { resolveSourcePath } from "./source-reachability-discovery.js"

const isRelativeSpecifier = ({ specifier }) => (
  specifier === "." || specifier === ".." ||
  specifier.startsWith("./") || specifier.startsWith("../")
)
const isNodeBuiltin = ({ specifier }) => (
  specifier.startsWith("node:") ||
  ["assert", "buffer", "crypto", "events", "fs", "http", "https", "module", "os", "path", "process", "stream", "url", "util", "worker_threads"].includes(specifier)
)

function extractTypeScriptImports({ file, source, typescript }) {
  const sourceFile = typescript.createSourceFile(
    file,
    source,
    typescript.ScriptTarget.Latest,
    true,
    file.endsWith(".tsx") ? typescript.ScriptKind.TSX : typescript.ScriptKind.TS,
  )
  const imports = []
  const uncertainties = []
  function visit(node) {
    if ((typescript.isImportDeclaration(node) || typescript.isExportDeclaration(node)) &&
      node.moduleSpecifier && typescript.isStringLiteral(node.moduleSpecifier)) {
      const kind = typescript.isImportDeclaration(node) ? "import" : "re-export"
      imports.push({
        specifier: node.moduleSpecifier.text,
        kind,
      })
    }
    if (typescript.isCallExpression(node) && node.expression.kind === typescript.SyntaxKind.ImportKeyword) {
      const [argument] = node.arguments
      if (argument && typescript.isStringLiteral(argument)) {
        imports.push({
          specifier: argument.text,
          kind: "dynamic-import",
        })
      } else {
        uncertainties.push({
          file,
          kind: "computed-dynamic-import",
          detail: "Non-literal TypeScript import() target",
        })
      }
    }
    if (typescript.isCallExpression(node) && typescript.isIdentifier(node.expression) &&
      node.expression.text === "require") {
      const [argument] = node.arguments
      if (argument && typescript.isStringLiteral(argument)) {
        imports.push({
          specifier: argument.text,
          kind: "require",
        })
      } else {
        uncertainties.push({
          file,
          kind: "computed-require",
          detail: "Non-literal TypeScript require() target",
        })
      }
    }
    typescript.forEachChild(node, visit)
  }
  visit(sourceFile)
  if (sourceFile.parseDiagnostics.length > 0) {
    const [diagnostic] = sourceFile.parseDiagnostics
    const location = sourceFile.getLineAndCharacterOfPosition(diagnostic.start ?? 0)
    throw new SyntaxError(`${file}:${location.line + 1}:${location.character + 1} TypeScript parse error`)
  }
  return {
    imports,
    uncertainties,
  }
}

function extractJavaScriptUncertainties({ file, source }) {
  const uncertainties = []
  const linter = new Linter()
  const rule = {
    create() {
      return {
        ImportExpression(node) {
          if (node.source.type !== "Literal" || typeof node.source.value !== "string") {
            uncertainties.push({
              file,
              kind: "computed-dynamic-import",
              detail: "Non-literal JavaScript import() target",
            })
          }
        },
        CallExpression(node) {
          if (node.callee.type === "Identifier" && node.callee.name === "require" &&
            (node.arguments[0]?.type !== "Literal" || typeof node.arguments[0]?.value !== "string")) {
            uncertainties.push({
              file,
              kind: "computed-require",
              detail: "Non-literal JavaScript require() target",
            })
          }
          if (node.callee.type === "MemberExpression" &&
            node.callee.object.type === "MetaProperty" && node.callee.property.name === "glob") {
            uncertainties.push({
              file,
              kind: "bundler-glob-loading",
              detail: "import.meta.glob targets are not expanded by this analyzer",
            })
          }
        },
      }
    },
  }
  const messages = linter.verify(source, {
    languageOptions: {
      ecmaVersion: "latest",
      sourceType: "module",
    },
    plugins: {
      reachability: {
        rules: {
          uncertainty: rule,
        },
      },
    },
    rules: {
      "reachability/uncertainty": "error",
    },
  })
  const parseError = messages.find(({ fatal }) => fatal)
  if (parseError) {
    throw new SyntaxError(`${file}:${parseError.line}:${parseError.column} ${parseError.message}`)
  }
  return uncertainties
}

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

function collectTypeScriptBindings({ file, source, typescript }) {
  const sourceFile = typescript.createSourceFile(file, source, typescript.ScriptTarget.Latest, true)
  const imports = []
  const exports = []
  function addNamedImports({ node, specifier }) {
    const bindings = node.importClause?.namedBindings
    if (bindings && typescript.isNamedImports(bindings)) {
      for (const element of bindings.elements) {
        imports.push({
          specifier,
          name: element.propertyName?.text ?? element.name.text,
        })
      }
    }
  }
  function addExportedDeclarations({ node }) {
    if (!typescript.canHaveModifiers(node)) {
      return
    }
    const modifiers = typescript.getModifiers(node) ?? []
    if (!modifiers.some((modifier) => modifier.kind === typescript.SyntaxKind.ExportKeyword)) {
      return
    }
    if (typescript.isVariableStatement(node)) {
      for (const declaration of node.declarationList.declarations) {
        if (typescript.isIdentifier(declaration.name)) {
          exports.push(declaration.name.text)
        }
      }
    } else if ((typescript.isFunctionDeclaration(node) || typescript.isClassDeclaration(node)) && node.name) {
      exports.push(node.name.text)
    }
  }
  function visit(node) {
    if (typescript.isImportDeclaration(node) && typescript.isStringLiteral(node.moduleSpecifier)) {
      addNamedImports({
        node,
        specifier: node.moduleSpecifier.text,
      })
    }
    if (typescript.isExportDeclaration(node) && node.moduleSpecifier &&
      typescript.isStringLiteral(node.moduleSpecifier) && node.exportClause &&
      typescript.isNamedExports(node.exportClause)) {
      for (const element of node.exportClause.elements) {
        imports.push({
          specifier: node.moduleSpecifier.text,
          name: element.propertyName?.text ?? element.name.text,
        })
        exports.push(element.name.text)
      }
    }
    addExportedDeclarations({ node })
    typescript.forEachChild(node, visit)
  }
  visit(sourceFile)
  return {
    imports,
    exports,
  }
}

function collectJavaScriptBindings({ source }) {
  const imports = []
  const exports = []
  const linter = new Linter()
  const rule = {
    create() {
      return {
        ImportDeclaration(node) {
          for (const specifier of node.specifiers) {
            if (specifier.type === "ImportSpecifier") {
              imports.push({
                specifier: node.source.value,
                name: specifier.imported.name ?? specifier.imported.value,
              })
            }
          }
        },
        ExportNamedDeclaration(node) {
          if (node.source && node.specifiers.length > 0) {
            for (const specifier of node.specifiers) {
              imports.push({
                specifier: node.source.value,
                name: specifier.local.name ?? specifier.local.value,
              })
            }
          }
          if (node.declaration?.id?.name) {
            exports.push(node.declaration.id.name)
          }
          for (const declaration of node.declaration?.declarations ?? []) {
            if (declaration.id.type === "Identifier") {
              exports.push(declaration.id.name)
            }
          }
          for (const specifier of node.specifiers) {
            exports.push(specifier.exported.name ?? specifier.exported.value)
          }
        },
      }
    },
  }
  linter.verify(source, {
    languageOptions: {
      ecmaVersion: "latest",
      sourceType: "module",
    },
    plugins: {
      bindings: {
        rules: {
          collect: rule,
        },
      },
    },
    rules: {
      "bindings/collect": "error",
    },
  })
  return {
    imports,
    exports,
  }
}

function analyzeModules({ modules, typescript }) {
  const analyses = new Map()
  const uncertainties = []
  for (const { file, source } of modules) {
    const isTypeScript = file.endsWith(".ts") || file.endsWith(".tsx")
    let analysis = {
      imports: [],
      uncertainties: [],
    }
    let bindings = {
      imports: [],
      exports: [],
    }
    if (isTypeScript && typescript) {
      analysis = extractTypeScriptImports({
        file,
        source,
        typescript,
      })
      bindings = collectTypeScriptBindings({
        file,
        source,
        typescript,
      })
    } else if (isTypeScript) {
      analysis.uncertainties.push({
        file,
        kind: "typescript-parser-unavailable",
        detail: "Dashboard TypeScript compiler API could not be loaded",
      })
    } else {
      analysis.imports = extractModuleImports({
        file,
        source,
      })
      analysis.uncertainties = extractJavaScriptUncertainties({
        file,
        source,
      })
      bindings = collectJavaScriptBindings({ source })
    }
    analyses.set(file, {
      ...analysis,
      bindings,
    })
    uncertainties.push(...analysis.uncertainties)
  }
  return {
    analyses,
    uncertainties,
  }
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

function collectUnusedNamedExports({ modules, analyses, usedImports, publicEntryFiles }) {
  const candidates = []
  for (const { file } of modules) {
    if (publicEntryFiles.has(file)) {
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
  const edges = buildEdges({
    modules,
    analyses,
    packageByName,
  })
  const { reachable, paths } = traceReachability({
    entryPoints,
    edges,
  })
  const publicEntryFiles = new Set(entryPoints
    .filter(({ kind }) => kind === "package-main" || kind === "package-export")
    .map(({ file }) => file)
    .filter(Boolean))
  const usedImports = collectUsedNamedImports({
    modules: [...modules, ...testModules],
    analyses: consumerAnalyses,
    packageByName,
  })
  const unusedNamedExportCandidates = collectUnusedNamedExports({
    modules,
    analyses,
    usedImports,
    publicEntryFiles,
  })
  const sourceFiles = modules.map(({ file }) => file)
  return {
    reachableModules: [...reachable].sort(),
    reachablePaths: Object.fromEntries(paths),
    unreachableCandidates: sourceFiles.filter((file) => !reachable.has(file)).sort(),
    unusedNamedExportCandidates,
    uncertainties,
    edgeCount: edges.length,
  }
}
