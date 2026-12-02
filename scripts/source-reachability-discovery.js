import { createRequire } from "node:module"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join, posix } from "node:path"

const SOURCE_ROOTS = Object.freeze(["apps", "packages", "scripts"])
const SOURCE_EXTENSIONS = Object.freeze([".js", ".mjs", ".cjs", ".ts", ".tsx"])
const EXCLUDED_DIRECTORIES = new Set([
  ".git",
  "build",
  "coverage",
  "dist",
  "fixtures",
  "generated",
  "mocks",
  "node_modules",
  "test",
  "test-helpers",
  "test-support",
  "tests",
  "vendor",
  "__fixtures__",
  "__mocks__",
  "__tests__",
])
const TEST_FILE_PATTERN = /\.(?:bench|fixture|generated|mock|spec|stories|test)\.(?:[cm]?js|tsx?)$/
const TEST_CONSUMER_PATTERN = /\.(?:test|spec|integration|scenario)\.(?:[cm]?js|tsx?)$/
const TEST_DIRECTORY_NAMES = new Set(["test", "tests", "__tests__"])
const EXCLUDED_TEST_DIRECTORIES = new Set([
  ".git",
  "build",
  "coverage",
  "dist",
  "fixtures",
  "generated",
  "mocks",
  "node_modules",
  "test-helpers",
  "test-support",
  "vendor",
  "__fixtures__",
  "__mocks__",
])
const NODE_COMMAND_PATTERN = /(?:^|[\s;&|])node(?:\.exe)?\s+(?:(?:--[^\s]+)\s+)*(?:"([^"]+)"|'([^']+)'|([^\s;&|]+))/g

const normalizePath = ({ path }) => path.replaceAll("\\", "/")

function isSourceFile({ path }) {
  const normalized = normalizePath({ path })
  const segments = normalized.split("/")
  const hasSupportedExtension = SOURCE_EXTENSIONS.some((extension) => normalized.endsWith(extension))
  const hasExcludedDirectory = segments.some((segment) => EXCLUDED_DIRECTORIES.has(segment.toLowerCase()))
  return SOURCE_ROOTS.includes(segments[0]) &&
    hasSupportedExtension &&
    !hasExcludedDirectory &&
    !TEST_FILE_PATTERN.test(normalized) &&
    !normalized.endsWith(".d.ts") &&
    !normalized.startsWith("/") &&
    !segments.includes("..")
}

function walkSourceFiles({ root, relativeDirectory, files }) {
  const directory = join(root, ...relativeDirectory.split("/"))
  const entries = readdirSync(directory, { withFileTypes: true })
  for (const entry of entries) {
    const path = `${relativeDirectory}/${entry.name}`
    if (entry.isDirectory()) {
      if (!EXCLUDED_DIRECTORIES.has(entry.name.toLowerCase())) {
        walkSourceFiles({
          root,
          relativeDirectory: path,
          files,
        })
      }
    } else if (entry.isFile() && isSourceFile({ path })) {
      files.push(path)
    }
  }
}

/**
 * Collect production JavaScript and TypeScript sources from workspace roots.
 *
 * @param {{repositoryRoot: string}} options
 * @returns {Array<{file: string, source: string}>}
 */
export function collectSourceFiles({ repositoryRoot }) {
  const paths = []
  for (const sourceRoot of SOURCE_ROOTS) {
    if (!existsSync(join(repositoryRoot, sourceRoot))) {
      throw new Error(`Required source root is missing: ${sourceRoot}`)
    }
    walkSourceFiles({
      root: repositoryRoot,
      relativeDirectory: sourceRoot,
      files: paths,
    })
  }
  return paths.sort().map((file) => ({
    file,
    source: readFileSync(join(repositoryRoot, ...file.split("/")), "utf8"),
  }))
}


function isTestConsumerFile({ file }) {
  const normalized = normalizePath({ path: file })
  const segments = normalized.split("/")
  const hasTestDirectory = segments.some((segment) => TEST_DIRECTORY_NAMES.has(segment.toLowerCase()))
  const hasTestFilename = TEST_CONSUMER_PATTERN.test(normalized)
  const hasSupportedExtension = SOURCE_EXTENSIONS.some((extension) => normalized.endsWith(extension))
  const hasExcludedDirectory = segments.some((segment) => EXCLUDED_TEST_DIRECTORIES.has(segment.toLowerCase()))
  return SOURCE_ROOTS.includes(segments[0]) &&
    hasSupportedExtension &&
    (hasTestDirectory || hasTestFilename) &&
    !hasExcludedDirectory &&
    !normalized.endsWith(".d.ts") &&
    !normalized.startsWith("/") &&
    !segments.includes("..")
}

function walkTestConsumerFiles({ root, relativeDirectory, files }) {
  const directory = join(root, ...relativeDirectory.split("/"))
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = `${relativeDirectory}/${entry.name}`
    if (entry.isDirectory()) {
      if (!EXCLUDED_TEST_DIRECTORIES.has(entry.name.toLowerCase())) {
        walkTestConsumerFiles({
          root,
          relativeDirectory: path,
          files,
        })
      }
    } else if (entry.isFile() && isTestConsumerFile({ file: path })) {
      files.push(path)
    }
  }
}

/**
 * Collect tests and scenarios as named-export consumers, never as production roots.
 *
 * @param {{repositoryRoot: string}} options
 * @returns {Array<{file: string, source: string}>}
 */
export function collectTestConsumerFiles({ repositoryRoot }) {
  const paths = []
  for (const sourceRoot of SOURCE_ROOTS) {
    walkTestConsumerFiles({
      root: repositoryRoot,
      relativeDirectory: sourceRoot,
      files: paths,
    })
  }
  return paths.sort().map((file) => ({
    file,
    source: readFileSync(join(repositoryRoot, ...file.split("/")), "utf8"),
  }))
}

/**
 * Read root and first-level workspace package manifests.
 *
 * @param {{repositoryRoot: string}} options
 * @returns {Array<{directory: string, manifest: object}>}
 */
export function collectPackages({ repositoryRoot }) {
  const directories = ["."]
  for (const root of ["apps", "packages"]) {
    const entries = readdirSync(join(repositoryRoot, root), { withFileTypes: true })
    for (const entry of entries) {
      const directory = `${root}/${entry.name}`
      if (entry.isDirectory() && existsSync(join(repositoryRoot, directory, "package.json"))) {
        directories.push(directory)
      }
    }
  }
  return directories.map((directory) => ({
    directory,
    manifest: JSON.parse(readFileSync(join(repositoryRoot, directory, "package.json"), "utf8")),
  }))
}

/**
 * Resolve a package-relative or importer-relative source path.
 *
 * @param {{base: string, sourceFiles: string[]}} options
 * @returns {string|null}
 */
export function resolveSourcePath({ base, sourceFiles }) {
  const normalized = normalizePath({ path: base })
  const available = new Set(sourceFiles)
  const extension = posix.extname(normalized)
  const candidates = extension
    ? [normalized]
    : [
        ...SOURCE_EXTENSIONS.map((item) => `${normalized}${item}`),
        ...SOURCE_EXTENSIONS.map((item) => posix.join(normalized, `index${item}`)),
      ]
  return candidates.find((candidate) => available.has(candidate)) ?? null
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

function addEntryPoint({ entryPoints, sourceFiles, base, kind, source, command }) {
  const target = normalizePath({ path: base })
  entryPoints.push({
    file: resolveSourcePath({
      base: target,
      sourceFiles,
    }),
    target,
    kind,
    source,
    command: command ?? null,
  })
}

function collectNodeCommandTargets({ command }) {
  const targets = []
  const pattern = new RegExp(NODE_COMMAND_PATTERN.source, "g")
  for (const match of command.matchAll(pattern)) {
    const [, doubleQuoted, singleQuoted, unquoted] = match
    const target = doubleQuoted ?? singleQuoted ?? unquoted
    if (target && !target.startsWith("-") && !target.includes("*")) {
      targets.push(target.replaceAll("\\", "/").replace(/^\.\//, ""))
    }
  }
  return targets
}

function addPackageEntryPoints({ entryPoints, sourceFiles, directory, manifest }) {
  if (manifest.main) {
    addEntryPoint({
      entryPoints,
      sourceFiles,
      base: posix.join(directory, manifest.main),
      kind: "package-main",
      source: `${directory}/package.json`,
    })
  }
  for (const target of collectExportTargets({ value: manifest.exports })) {
    if (target.startsWith("./")) {
      addEntryPoint({
        entryPoints,
        sourceFiles,
        base: posix.join(directory, target.slice(2)),
        kind: "package-export",
        source: `${directory}/package.json`,
      })
    }
  }
  const bins = typeof manifest.bin === "string"
    ? { [manifest.name ?? "cli"]: manifest.bin }
    : manifest.bin ?? {}
  for (const target of Object.values(bins)) {
    addEntryPoint({
      entryPoints,
      sourceFiles,
      base: posix.join(directory, target),
      kind: "package-bin",
      source: `${directory}/package.json#bin`,
    })
  }
}

function addPackageScriptEntryPoints({ entryPoints, sourceFiles, directory, manifest }) {
  for (const [name, command] of Object.entries(manifest.scripts ?? {})) {
    const prefix = directory === "." ? "" : `${directory}/`
    const source = `${prefix}package.json#scripts.${name}`
    const targets = collectNodeCommandTargets({ command })
    if (targets.length === 0) {
      entryPoints.push({
        file: null,
        target: null,
        kind: "package-script-command",
        source,
        command,
      })
    }
    for (const target of targets) {
      addEntryPoint({
        entryPoints,
        sourceFiles,
        base: posix.join(directory, target),
        kind: "package-script",
        source,
        command,
      })
    }
  }
}

function addAngularEntryPoints({ entryPoints, sourceFiles, repositoryRoot, directory }) {
  const configPath = join(repositoryRoot, directory, "angular.json")
  if (!existsSync(configPath)) {
    return
  }
  const angular = JSON.parse(readFileSync(configPath, "utf8"))
  for (const [name, project] of Object.entries(angular.projects ?? {})) {
    const browser = project.architect?.build?.options?.browser ??
      project.targets?.build?.options?.browser
    if (browser) {
      addEntryPoint({
        entryPoints,
        sourceFiles,
        base: posix.join(directory, browser),
        kind: "application-bootstrap",
        source: `${directory}/angular.json#${name}.build.browser`,
      })
    }
  }
}

function addWorkflowCommand({ entryPoints, source, command }) {
  entryPoints.push({
    file: null,
    target: null,
    kind: "workflow-command",
    source,
    command,
  })
}

function addWorkflowEntryPoints({ entryPoints, sourceFiles, repositoryRoot }) {
  const directory = join(repositoryRoot, ".github", "workflows")
  if (!existsSync(directory)) {
    return
  }
  const workflowFiles = readdirSync(directory).filter((name) => /\.ya?ml$/i.test(name)).sort()
  for (const name of workflowFiles) {
    const source = `.github/workflows/${name}`
    const content = readFileSync(join(directory, name), "utf8")
    let runBlockIndent = -1
    for (const line of content.split("\n")) {
      const runMatch = line.match(/^(\\s*)(?:-\\s*)?run:\\s*(.*)$/)
      const command = runMatch?.[2]?.trim() ?? ""
      if (runMatch) {
        addWorkflowCommand({
          entryPoints,
          source,
          command,
        })
        runBlockIndent = ["|", "|-", "|+", ">", ">-", ">+"].includes(command) ? runMatch[1].length : -1
      } else if (runBlockIndent >= 0 && line.trim().length > 0) {
        const indent = line.match(/^\\s*/)[0].length
        if (indent > runBlockIndent) {
          addWorkflowCommand({
            entryPoints,
            source,
            command: line.trim(),
          })
        } else {
          runBlockIndent = -1
        }
      }
      const targets = collectNodeCommandTargets({ command: line })
      for (const target of targets) {
        addEntryPoint({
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

/**
 * Derive package, application, CLI and CI entry points from repository metadata.
 *
 * @param {{repositoryRoot: string, sourceFiles: string[], packages: Array<object>}} options
 * @returns {{entryPoints: Array<object>, packageByName: Map<string, object>}}
 */
export function collectEntryPoints({ repositoryRoot, sourceFiles, packages }) {
  const entryPoints = []
  const packageByName = new Map()
  for (const { directory, manifest } of packages) {
    if (manifest.name) {
      packageByName.set(manifest.name, {
        directory,
        manifest,
      })
    }
    addPackageEntryPoints({
      entryPoints,
      sourceFiles,
      directory,
      manifest,
    })
    addPackageScriptEntryPoints({
      entryPoints,
      sourceFiles,
      directory,
      manifest,
    })
    addAngularEntryPoints({
      entryPoints,
      sourceFiles,
      repositoryRoot,
      directory,
    })
  }
  addWorkflowEntryPoints({
    entryPoints,
    sourceFiles,
    repositoryRoot,
  })
  const unique = new Map()
  for (const entryPoint of entryPoints) {
    unique.set(JSON.stringify(entryPoint), entryPoint)
  }
  return {
    entryPoints: [...unique.entries()].sort().map(([, entryPoint]) => entryPoint),
    packageByName,
  }
}

/**
 * Load the Dashboard's declared TypeScript compiler without adding a root dependency.
 *
 * @param {{repositoryRoot: string, suppliedTypeScript?: object}} options
 * @returns {object|null}
 */
export function loadTypeScript({ repositoryRoot, suppliedTypeScript }) {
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
