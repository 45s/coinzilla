import assert from "node:assert/strict"
import { readFile, stat } from "node:fs/promises"
import { join } from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"

const sourceRoot = fileURLToPath(new URL("../../src/", import.meta.url))
const canonicalFiles = [
  "ledger/domain/calculate-market-ledger.js",
  "ledger/use-cases/ledger-queries.js",
  "ledger/use-cases/synchronize-ledger.js",
  "ledger/use-cases/get-exchange-account-positions.js",
  "ledger/application/ports/ledger-execution-query-repository.js",
  "ledger/application/ports/ledger-execution-repository.js",
  "ledger/application/ports/ledger-history-cursor-repository.js",
  "ledger/application/ports/ledger-order-history-repository.js",
  "ledger/infrastructure/ledger-execution-repository.js",
  "ledger/infrastructure/ledger-history-repositories.js",
  "ledger/infrastructure/prepare-ledger-persistence.js",
  "ledger/infrastructure/resolve-ledger-sqlite-filename.js",
  "ledger/infrastructure/subscribe-live-ledger-executions.js",
]
const compatibilityFacades = [
  "domain/ledger/calculate-market-ledger.js",
  "use-cases/ledger/ledger-queries.js",
  "use-cases/ledger/synchronize-ledger.js",
  "use-cases/get-exchange-account-positions.js",
  "persistence/application/ports/ledger-execution-query-repository.js",
  "persistence/application/ports/ledger-execution-repository.js",
  "persistence/application/ports/ledger-history-cursor-repository.js",
  "persistence/application/ports/ledger-order-history-repository.js",
  "persistence/infrastructure/ledger-execution-repository.js",
  "persistence/infrastructure/ledger-history-repositories.js",
  "persistence/infrastructure/prepare-ledger-persistence.js",
  "persistence/infrastructure/resolve-ledger-sqlite-filename.js",
  "persistence/infrastructure/subscribe-live-ledger-executions.js",
]

test("keeps Ledger implementations in the Ledger bounded context", async () => {
  for (const relativePath of canonicalFiles) {
    const details = await stat(join(sourceRoot, relativePath))
    assert.equal(details.isFile(), true, `Canonical Ledger module is missing: ${relativePath}`)
  }
  for (const relativePath of compatibilityFacades) {
    const source = await readFile(join(sourceRoot, relativePath), "utf8")
    assert.match(source, /^export \* from ["'][^"']+["']$/u,
      `Legacy Ledger path must remain a thin compatibility re-export: ${relativePath}`)
  }
})
