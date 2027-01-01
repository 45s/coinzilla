import assert from "node:assert/strict"
import test from "node:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { resolveLedgerProvider } from "./resolve-ledger-provider.js"

const profile = {
  required: false,
}

test("resolves the isolated SQLite Ledger provider for an explicit trading mode", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "coinzilla-ledger-provider-"))
  t.after(() => rmSync(directory, {
    recursive: true,
    force: true,
  }))
  let providerSelection

  const result = await resolveLedgerProvider({
    profile,
    providerName: "sqlite",
    env: { HARVESTER_DATABASE_DIRECTORY: directory },
    tradingMode: "testnet",
    persistenceComposition: {
      createProvider: ({ profileName, factories }) => {
        providerSelection = profileName
        return factories.sqlite()
      },
    },
    createSqliteProviderFactory: ({ filename, timeout }) => ({
      filename,
      timeout,
    }),
  })

  assert.equal(providerSelection, "ledger")
  assert.equal(result.provider.timeout, 5_000)
  assert.match(result.provider.filename, /ledger\.db$/)
  assert.equal(result.databaseName, "ledger.db")
})

test("rejects SQLite provider resolution without an explicit supported trading mode", async () => {
  await assert.rejects(
    resolveLedgerProvider({
      profile,
      providerName: "sqlite",
      env: {},
      tradingMode: "paper",
      persistenceComposition: {
        createProvider: ({ factories }) => factories.sqlite(),
      },
      createSqliteProviderFactory: () => ({}),
    }),
    (error) => error.code === "LEDGER_SQLITE_TRADING_MODE_INVALID",
  )
})

test("rejects unsupported Ledger provider names with the stable persistence code", async () => {
  await assert.rejects(
    resolveLedgerProvider({
      profile,
      providerName: "memory",
      env: {},
      tradingMode: "testnet",
    }),
    (error) => error.code === "HARVESTER_PERSISTENCE_PROVIDER_UNSUPPORTED",
  )
})
