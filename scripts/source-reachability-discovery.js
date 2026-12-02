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
