import assert from "node:assert/strict"
import { readFile, readdir } from "node:fs/promises"
import path from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"

const sourceRoot = fileURLToPath(new URL(".", import.meta.url))
const packageRoot = path.resolve(sourceRoot, "..")

async function listJavaScriptFiles(directory) {
  const entries = await readdir(directory, { withFileTypes: true })
  const nested = await Promise.all(entries.map(async (entry) => {
    const entryPath = path.join(directory, entry.name)
    if (entry.isDirectory()) {
      return listJavaScriptFiles(entryPath)
    }
    return entry.isFile() && entry.name.endsWith(".js") && !entry.name.endsWith(".test.js")
      ? [entryPath]
      : []
  }))
  return nested.flat()
}

function readImportSpecifiers(source) {
  const specifiers = []
  const staticImport = /\b(?:import|export)\s+(?:[\s\S]*?\s+from\s+)?["']([^"']+)["']/g
  const dynamicImport = /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g
  for (const pattern of [staticImport, dynamicImport]) {
    for (const match of source.matchAll(pattern)) {
      specifiers.push(match[1])
    }
  }
  return specifiers
}

async function collectLayerImports(layer) {
  const files = await listJavaScriptFiles(path.join(sourceRoot, layer))
  const imports = []
  for (const file of files) {
    const source = await readFile(file, "utf8")
    for (const specifier of readImportSpecifiers(source)) {
      const target = specifier.startsWith(".")
        ? path.resolve(path.dirname(file), specifier)
        : specifier
      imports.push({
        file: path.relative(packageRoot, file).replaceAll("\\", "/"),
        specifier,
        target: typeof target === "string" ? target.replaceAll("\\", "/") : target,
      })
    }
  }
  return imports
}

test("database domain depends inward and contains no provider implementation imports", async () => {
  const imports = await collectLayerImports("domain")
  const violations = imports.filter(({ target, specifier }) =>
    target.includes("/src/application/") ||
    target.includes("/src/infrastructure/") ||
    specifier === "node:sqlite" ||
    /^(?:mongodb|bson)(?:\/|$)/.test(specifier),
  )
  assert.deepEqual(
    violations,
    [],
    "Database domain contracts and policies must not depend on application, provider adapters, SQLite, MongoDB, or BSON implementation details.",
  )
})

test("database application composes provider-neutral ports without importing provider adapters", async () => {
  const imports = await collectLayerImports("application")
  const violations = imports.filter(({ target, specifier }) =>
    target.includes("/src/infrastructure/") ||
    specifier === "node:sqlite" ||
    /^(?:mongodb|bson)(?:\/|$)/.test(specifier),
  )
  assert.deepEqual(
    violations,
    [],
    "Database application orchestration must depend on provider-neutral contracts and must not select or import a concrete provider implementation.",
  )
})

test("public database facades keep provider selection outside the provider-neutral application use case", async () => {
  const [databaseFacade, providerNeutralUseCase, packageEntry] = await Promise.all([
    readFile(path.join(sourceRoot, "database.js"), "utf8"),
    readFile(path.join(sourceRoot, "application/use-cases/create-database.js"), "utf8"),
    readFile(path.join(sourceRoot, "index.js"), "utf8"),
  ])
  assert.match(databaseFacade, /application\/use-cases\/create-database\.js/)
  assert.doesNotMatch(
    providerNeutralUseCase,
    /infrastructure\/(?:sqlite|mongodb)\//,
    "The provider-neutral factory must not import a concrete provider.",
  )
  assert.match(packageEntry, /export \{ createDatabase \} from ["']\.\/database\.js["']/)
  assert.match(packageEntry, /export \{ createSqliteDatabase, restoreSqliteDatabase \} from ["']\.\/sqlite-database\.js["']/)
  assert.match(packageEntry, /export \{ createMongoProvider \} from ["']\.\/infrastructure\/mongodb\/provider\.js["']/)
})
