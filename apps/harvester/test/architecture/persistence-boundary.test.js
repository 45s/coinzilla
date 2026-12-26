import assert from "node:assert/strict"
import { readdir, readFile } from "node:fs/promises"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { it } from "node:test"

const sourceRoot = fileURLToPath(new URL("../../src/", import.meta.url))
const FORBIDDEN_IMPORTS = [
  /from\s+["']@coinzilla\/db["']/u,
  /from\s+["']node:sqlite["']/u,
  /from\s+["'](?:node:fs(?:\/promises)?|node:path|fs|path|mongodb|better-sqlite3|sqlite3|pg|mysql2)["']/u,
  /from\s+["'][^"']*(?:persistence|ledger)\/infrastructure/u,
  /import\s*\(\s*["'](?:@coinzilla\/db|node:sqlite|node:fs(?:\/promises)?|node:path|mongodb|better-sqlite3|sqlite3|pg|mysql2)["']\s*\)/u,
]

async function collectJavaScriptFiles(directory) {
  const entries = await readdir(directory, { withFileTypes: true })
  const files = []
  for (const entry of entries) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) {
      files.push(...await collectJavaScriptFiles(path))
    } else if (entry.isFile() && entry.name.endsWith(".js") && !entry.name.endsWith(".test.js")) {
      files.push(path)
    }
  }
  return files
}

async function assertNoInfrastructurePersistenceImports({ directory, layer }) {
  const files = await collectJavaScriptFiles(directory)
  for (const file of files) {
    const source = await readFile(file, "utf8")
    for (const pattern of FORBIDDEN_IMPORTS) {
      assert.equal(
        pattern.test(source),
        false,
        `${layer} must not import provider or infrastructure persistence details: ${file}`,
      )
    }
  }
}

it("keeps Domain independent from database providers and persistence infrastructure", async () => {
  await assertNoInfrastructurePersistenceImports({ directory: join(sourceRoot, "domain"),
layer: "Domain" })
  await assertNoInfrastructurePersistenceImports({ directory: join(sourceRoot, "ledger", "domain"),
    layer: "Ledger domain" })
})

it("keeps Application use cases and ports independent from database providers", async () => {
  await assertNoInfrastructurePersistenceImports({ directory: join(sourceRoot, "application"),
layer: "Application" })
  await assertNoInfrastructurePersistenceImports({ directory: join(sourceRoot, "ledger", "application"),
    layer: "Ledger application" })
  await assertNoInfrastructurePersistenceImports({ directory: join(sourceRoot, "use-cases"),
layer: "Application use cases" })
  await assertNoInfrastructurePersistenceImports({ directory: join(sourceRoot, "ledger", "use-cases"),
    layer: "Ledger use cases" })
})

it("keeps strategies independent from database providers and persistence infrastructure", async () => {
  await assertNoInfrastructurePersistenceImports({ directory: join(sourceRoot, "strategies"),
layer: "Strategies" })
})

it("keeps provider construction inside owning infrastructure boundaries", async () => {
  const files = await collectJavaScriptFiles(sourceRoot)
  const allowedPrefixes = [
    join(sourceRoot, "persistence", "infrastructure"),
    join(sourceRoot, "ledger", "infrastructure"),
    join(sourceRoot, "youtube-manager", "infrastructure", "persistence"),
  ]
  const providerImports = [
    /from\s+["']@coinzilla\/db["']/u,
    /from\s+["']node:sqlite["']/u,
    /\bcreate(?:Database|SqliteProvider|MongoProvider|SqliteDatabase)\s*\(/u,
  ]
  for (const file of files) {
    if (allowedPrefixes.some((prefix) => file.startsWith(prefix))) {
      continue
    }
    const source = await readFile(file, "utf8")
    for (const pattern of providerImports) {
      assert.equal(
        pattern.test(source),
        false,
        `Provider construction must stay in persistence or Ledger infrastructure: ${file}`,
      )
    }
  }
})
