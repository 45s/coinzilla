import { createRequire } from "node:module"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join, posix } from "node:path"

import { Linter } from "eslint"
import { extractModuleImports } from "./module-import-analysis.js"

const SOURCE_ROOTS = Object.freeze(["apps", "packages", "scripts"])
const SOURCE_EXTENSIONS = Object.freeze([".js", ".mjs", ".cjs", ".ts", ".tsx"])
const EXCLUDED_DIRECTORIES = new Set([
  ".git", "build", "coverage", "dist", "fixtures", "generated", "mocks",
  "node_modules", "test", "test-helpers", "test-support", "tests", "vendor",
  "__fixtures__", "__mocks__", "__tests__",
])
const TEST_FILE_PATTERN = /\.(?:bench|fixture|generated|mock|spec|stories|test)\.(?:[cm]?js|tsx?)$/
const NODE_COMMAND_PATTERN = /(?:^|[\s;&|])node(?:\.exe)?\s+(?:(?:--[^\s]+)\s+)*(?:"([^"]+)"|'([^']+)'|([^\s;&|]+))/g

const normalizePath = ({ path }) => path.replaceAll("\\", "/")
const isRelativeSpecifier = ({ specifier }) => (
  specifier === "." || specifier === ".." ||
  specifier.startsWith("./") || specifier.startsWith("../")
)
const isNodeBuiltin = ({ specifier }) => (
  specifier.startsWith("node:") ||
  ["assert", "buffer", "crypto", "events", "fs", "http", "https", "module", "os", "path", "process", "stream", "url", "util", "worker_threads"].includes(specifier)
)

function isSourceFile({ path }) {
  const normalized = normalizePath({ path })
  const segments = normalized.split("/")
  return SOURCE_ROOTS.includes(segments[0]) &&
    SOURCE_EXTENSIONS.some((extension) => normalized.endsWith(extension)) &&
    !segments.some((segment) => EXCLUDED_DIRECTORIES.has(segment.toLowerCase())) &&
    !TEST_FILE_PATTERN.test(normalized) &&
    !normalized.endsWith(".d.ts") &&
    !normalized.startsWith("/") &&
    !segments.includes("..")
}

function walkSourceFiles({ root, relativeDirectory, files }) {
  const directory = join(root, ...relativeDirectory.split("/"))
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = `${relativeDirectory}/${entry.name}`
    if (entry.isDirectory()) {
      if (!EXCLUDED_DIRECTORIES.has(entry.name.toLowerCase())) {
        walkSourceFiles({ root, relativeDirectory: path, files })
      }
    } else if (entry.isFile() && isSourceFile({ path })) {
      files.push({
        file: path,
        source: readFileSync(join(root, ...path.split("/")), "utf8"),
      })
    }
  }
}

function collectSourceFiles({ repositoryRoot }) {
  const files = []
  for (const sourceRoot of SOURCE_ROOTS) {
    if (!existsSync(join(repositoryRoot, sourceRoot))) {
      throw new Error(`Required source root is missing: ${sourceRoot}`)
    }
    walkSourceFiles({ root: repositoryRoot, relativeDirectory: sourceRoot, files })
  }
  return files.sort((left, right) => left.file.localeCompare(right.file))
}

function readJson({ file }) {
  return JSON.parse(readFileSync(file, "utf8"))
}

function collectPackages({ repositoryRoot }) {
  const directories = ["."]
  for (const root of ["apps", "packages"]) {
    for (const entry of readdirSync(join(repositoryRoot, root), { withFileTypes: true })) {
      const directory = `${root}/${entry.name}`
      if (entry.isDirectory() && existsSync(join(repositoryRoot, directory, "package.json"))) {
        directories.push(directory)
      }
    }
  }
  return directories.map((directory) => ({
    directory,
    manifest: readJson({
      file: join(repositoryRoot, directory, "package.json"),
    }),
  }))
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

function resolveFileCandidates({ base, sourceFiles }) {
  const available = new Set(sourceFiles)
  const extension = posix.extname(base)
  const candidates = extension
    ? [base]
    : [
        ...SOURCE_EXTENSIONS.map((item) => `${base}${item}`),
        ...SOURCE_EXTENSIONS.map((item) => posix.join(base, `index${item}`)),
      ]
  return candidates.filter((candidate) => available.has(candidate))
}

function addEntryPointTarget({ entryPoints, sourceFiles, base, kind, source, command }) {
  const normalized = normalizePath({ path: base })
  const file = resolveFileCandidates({ base: normalized, sourceFiles })[0] ?? null
  entryPoints.push({
    file,
    target: normalized,
    kind,
    source,
    command: command ?? null,
  })
}

function collectNodeCommandTargets({ command }) {
  const targets = []
  const pattern = new RegExp(NODE_COMMAND_PATTERN.source, "g")
  for (const match of command.matchAll(pattern)) {
    const target = match[1] ?? match[2] ?? match[3]
    if (target && !target.startsWith("-") && !target.includes("*")) {
      targets.push(target.replaceAll("\\", "/").replace(/^\.\//, ""))
    }
  }
  return targets
}

function addPackageEntryPoints({ entryPoints, sourceFiles, directory, manifest }) {
  if (manifest.main) {
    addEntryPointTarget({
      entryPoints,
      sourceFiles,
      base: posix.join(directory, manifest.main),
      kind: "package-main",
      source: `${directory}/package.json`,
    })
  }
  for (const target of collectExportTargets({ value: manifest.exports })) {
    if (target.startsWith("./")) {
      addEntryPointTarget({
        entryPoints,
        sourceFiles,
        base: posix.join(directory, target.slice(2)),
        kind: "package-export",
        source: `${directory}/package.json`,
      })
    }
  }
}

function addPackageScriptEntryPoints({ entryPoints, sourceFiles, directory, manifest }) {
  for (const [name, script] of Object.entries(manifest.scripts ?? {})) {
    const source = `${directory === "." ? "" : `${directory}/`}package.json#scripts.${name}`
    const targets = collectNodeCommandTargets({ command: script })
    if (targets.length === 0) {
      entryPoints.push({
        file: null,
        target: null,
        kind: "package-script-command",
        source,
        command: script,
      })
    }
    for (const target of targets) {
      addEntryPointTarget({
        entryPoints,
        sourceFiles,
        base: posix.join(directory, target),
        kind: "package-script",
        source,
        command: script,
      })
    }
  }
}

function addAngularEntryPoints({ entryPoints, sourceFiles, repositoryRoot, directory }) {
  const configPath = join(repositoryRoot, directory, "angular.json")
  if (!existsSync(configPath)) {
    return
  }
  const angular = readJson({ file: configPath })
  for (const [name, project] of Object.entries(angular.projects ?? {})) {
    const browser = project.architect?.build?.options?.browser ??
      project.targets?.build?.options?.browser
    if (browser) {
      addEntryPointTarget({
        entryPoints,
        sourceFiles,
        base: posix.join(directory, browser),
        kind: "application-bootstrap",
        source: `${directory}/angular.json#${name}.build.browser`,
      })
    }
  }
}

function addWorkflowEntryPoints({ entryPoints, sourceFiles, repositoryRoot }) {
  const directory = join(repositoryRoot, ".github", "workflows")
  if (!existsSync(directory)) {
    return
  }
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (!entry.isFile() || !/\.ya?ml$/i.test(entry.name)) {
      continue
    }
    const source = `.github/workflows/${entry.name}`
    const content = readFileSync(join(directory, entry.name), "utf8")
    for (const line of content.split("\n")) {
      for (const target of collectNodeCommandTargets({ command: line })) {
        addEntryPointTarget({
          entryPoints,
          sourceFiles,
          base: target,
          kind: "workflow-script",
          source,
          command: line.trim(),
        })
      }
    }
  }
}

function collectEntryPoints({ repositoryRoot, sourceFiles, packages }) {
  const entryPoints = []
  const packageByName = new Map()
  for (const { directory, manifest } of packages) {
    if (manifest.name) {
      packageByName.set(manifest.name, { directory, manifest })
    }
    addPackageEntryPoints({ entryPoints, sourceFiles, directory, manifest })
    addPackageScriptEntryPoints({ entryPoints, sourceFiles, directory, manifest })
    addAngularEntryPoints({ entryPoints, sourceFiles, repositoryRoot, directory })
  }
  addWorkflowEntryPoints({ entryPoints, sourceFiles, repositoryRoot })
  const unique = new Map()
  for (const entryPoint of entryPoints) {
    unique.set(JSON.stringify(entryPoint), entryPoint)
  }
  return {
    entryPoints: [...unique.values()].sort((left, right) => (
      `${left.file ?? ""}:${left.source}`.localeCompare(`${right.file ?? ""}:${right.source}`)
    )),
    packageByName,
  }
}

function loadTypeScript({ repositoryRoot, suppliedTypeScript }) {
  if (suppliedTypeScript) {
    return suppliedTypeScript
  }
  try {
    const require = createRequire(join(repositoryRoot, "apps", "dashboard", "package.json"))
    return require("typescript")
  } catch {
    return null
  }
}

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
      node.moduleSpecifier) {
      if (typescript.isStringLiteral(node.moduleSpecifier)) {
        imports.push({
          specifier: node.moduleSpecifier.text,
          kind: typescript.isImportDeclaration(node) ? "import" : "re-export",
        })
      }
    } else if (typescript.isCallExpression(node) &&
      node.expression.kind === typescript.SyntaxKind.ImportKeyword) {
      const argument = node.arguments[0]
      if (argument && typescript.isStringLiteral(argument)) {
        imports.push({ specifier: argument.text, kind: "dynamic-import" })
      } else {
        uncertainties.push({
          file,
          kind: "computed-dynamic-import",
          detail: "Non-literal TypeScript import() target",
        })
      }
    } else if (typescript.isCallExpression(node) &&
      typescript.isIdentifier(node.expression) && node.expression.text === "require") {
      const argument = node.arguments[0]
      if (argument && typescript.isStringLiteral(argument)) {
        imports.push({ specifier: argument.text, kind: "require" })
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
    const diagnostic = sourceFile.parseDiagnostics[0]
    const location = sourceFile.getLineAndCharacterOfPosition(diagnostic.start ?? 0)
    throw new SyntaxError(`${file}:${location.line + 1}:${location.character + 1} TypeScript parse error`)
  }
  return { imports, uncertainties }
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
            node.callee.object.type === "MetaProperty" &&
            node.callee.property.name === "glob") {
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
    languageOptions: { ecmaVersion: "latest", sourceType: "module" },
    plugins: { reachability: { rules: { uncertainty: rule } } },
    rules: { "reachability/uncertainty": "error" },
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
    } else if (!subpath && typeof manifest.exports === "object") {
      target = manifest.exports["."]
    } else if (!subpath) {
      target = manifest.exports
    }
  }
  for (const candidate of collectExportTargets({ value: target })) {
    if (candidate.startsWith("./")) {
      const base = posix.join(directory, candidate.slice(2))
      const file = resolveFileCandidates({ base, sourceFiles })[0]
      if (file) {
        return file
      }
    }
  }
  return null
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
    return resolveFileCandidates({ base, sourceFiles })[0] ?? null
  }
  return resolveWorkspaceSpecifier({ specifier, packageByName, sourceFiles })
}

function collectTypeScriptBindings({ file, source, typescript }) {
  const sourceFile = typescript.createSourceFile(file, source, typescript.ScriptTarget.Latest, true)
  const imports = []
  const exports = []
  function visit(node) {
    if (typescript.isImportDeclaration(node) && typescript.isStringLiteral(node.moduleSpecifier)) {
      const bindings = node.importClause?.namedBindings
      if (bindings && typescript.isNamedImports(bindings)) {
        for (const element of bindings.elements) {
          imports.push({
            specifier: node.moduleSpecifier.text,
            name: element.propertyName?.text ?? element.name.text,
          })
        }
      }
    }
    if (typescript.canHaveModifiers(node)) {
      const modifiers = typescript.getModifiers(node) ?? []
      if (modifiers.some((modifier) => modifier.kind === typescript.SyntaxKind.ExportKeyword)) {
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
    }
    if (typescript.isExportDeclaration(node) && node.exportClause &&
      typescript.isNamedExports(node.exportClause)) {
      for (const element of node.exportClause.elements) {
        exports.push(element.name.text)
      }
    }
    typescript.forEachChild(node, visit)
  }
  visit(sourceFile)
  return { imports, exports }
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
    languageOptions: { ecmaVersion: "latest", sourceType: "module" },
    plugins: { bindings: { rules: { collect: rule } } },
    rules: { "bindings/collect": "error" },
  })
  return { imports, exports }
}

function collectModuleAnalysis({ modules, typescript }) {
  const analyses = new Map()
  const uncertainties = []
  for (const { file, source } of modules) {
    const isTypeScript = file.endsWith(".ts") || file.endsWith(".tsx")
    const analysis = isTypeScript
      ? typescript
        ? extractTypeScriptImports({ file, source, typescript })
        : {
            imports: [],
            uncertainties: [{
              file,
              kind: "typescript-parser-unavailable",
              detail: "Dashboard TypeScript compiler API could not be loaded",
            }],
          }
      : {
          imports: extractModuleImports({ file, source }),
          uncertainties: extractJavaScriptUncertainties({ file, source }),
        }
    let bindings = { imports: [], exports: [] }
    if (isTypeScript && typescript) {
      bindings = collectTypeScriptBindings({ file, source, typescript })
    } else if (!isTypeScript) {
      bindings = collectJavaScriptBindings({ source })
    }
    analyses.set(file, { ...analysis, bindings })
    uncertainties.push(...analysis.uncertainties)
  }
  return { analyses, uncertainties }
}

function buildEdges({ modules, analyses, packageByName }) {
  const sourceFiles = modules.map(({ file }) => file)
  const edges = []
  for (const { file } of modules) {
    for (const { specifier, kind } of analyses.get(file).imports) {
      const target = resolveImport({ importer: file, specifier, sourceFiles, packageByName })
      if (target) {
        edges.push({ from: file, to: target, specifier, kind })
      }
    }
  }
  return edges.sort((left, right) => (
    `${left.from}:${left.to}`.localeCompare(`${right.from}:${right.to}`)
  ))
}

function traceReachableModules({ entryPoints, edges }) {
  const entryFiles = [...new Set(entryPoints.map(({ file }) => file).filter(Boolean))].sort()
  const adjacency = new Map()
  for (const edge of edges) {
    const targets = adjacency.get(edge.from) ?? []
    targets.push(edge.to)
    adjacency.set(edge.from, targets)
  }
  const reachable = new Set()
  const paths = new Map()
  const queue = entryFiles.map((file) => ({ file, path: [file] }))
  while (queue.length > 0) {
    const current = queue.shift()
    if (reachable.has(current.file)) {
      continue
    }
    reachable.add(current.file)
    paths.set(current.file, current.path)
    for (const target of adjacency.get(current.file) ?? []) {
      if (!reachable.has(target)) {
        queue.push({ file: target, path: [...current.path, target] })
      }
    }
  }
  return { reachable, paths }
}

function collectUsedNamedImports({ modules, analyses, packageByName }) {
  const sourceFiles = modules.map(({ file }) => file)
  const usedImports = new Map()
  for (const { file } of modules) {
    for (const imported of analyses.get(file).bindings.imports) {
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

function collectUnusedNamedExportCandidates({ modules, analyses, usedImports, publicEntryFiles }) {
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
          reason: "No matching named import was found in the statically analyzed workspace sources.",
        })
      }
    }
  }
  return candidates.sort((left, right) => (
    `${left.file}:${left.name}`.localeCompare(`${right.file}:${right.name}`)
  ))
}

/**
 * Create a deterministic, report-only reachability report for workspace source.
 *
 * Entry points come from package main/exports, Angular browser bootstraps,
 * root/package Node scripts, and direct Node commands in GitHub workflows.
 * The analyzer never executes application code and never deletes candidates.
 *
 * @param {{repositoryRoot: string, typescript?: object}} options
 * @returns {object}
 */
export function createSourceReachabilityReport({ repositoryRoot, typescript: suppliedTypeScript }) {
  const modules = collectSourceFiles({ repositoryRoot })
  const sourceFiles = modules.map(({ file }) => file)
  const packages = collectPackages({ repositoryRoot })
  const { entryPoints, packageByName } = collectEntryPoints({
    repositoryRoot,
    sourceFiles,
    packages,
  })
  const typescript = loadTypeScript({ repositoryRoot, suppliedTypeScript })
  const { analyses, uncertainties } = collectModuleAnalysis({ modules, typescript })
  const edges = buildEdges({ modules, analyses, packageByName })
  const { reachable, paths } = traceReachableModules({ entryPoints, edges })
  const publicEntryFiles = new Set(entryPoints
    .filter(({ kind }) => kind === "package-main" || kind === "package-export")
    .map(({ file }) => file)
    .filter(Boolean))
  const usedImports = collectUsedNamedImports({ modules, analyses, packageByName })
  const unusedNamedExportCandidates = collectUnusedNamedExportCandidates({
    modules,
    analyses,
    usedImports,
    publicEntryFiles,
  })
  return {
    mode: "report-only",
    moduleCount: sourceFiles.length,
    entryPoints,
    reachableModules: [...reachable].sort(),
    reachablePaths: Object.fromEntries([...paths.entries()].sort(([left], [right]) => left.localeCompare(right))),
    unreachableCandidates: sourceFiles.filter((file) => !reachable.has(file)).sort(),
    unusedNamedExportCandidates,
    uncertainties: uncertainties.sort((left, right) => (
      `${left.file}:${left.kind}`.localeCompare(`${right.file}:${right.kind}`)
    )),
    edgeCount: edges.length,
    limitations: [
      "Computed dynamic loading and import.meta.glob are reported as uncertainty; targets are not inferred by executing code.",
      "Only workspace package imports are resolved. External dependencies and Node built-ins are outside this source graph.",
      "Named-export usage is static-import based; reflection, string-keyed registries and dynamically accessed exports may be missed.",
      "Commands without a directly identifiable Node source file remain represented as command entry points with file=null.",
      "Test files are excluded from production reachability; their package test commands remain represented as entry points.",
    ],
  }
}
