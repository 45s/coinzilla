import assert from "node:assert/strict"
import { link, mkdtemp, rm, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"
import { it } from "node:test"
import { resolveLedgerSqliteFilename } from "./resolve-ledger-sqlite-filename.js"

it("places the Ledger SQLite file beside the environment-specific trading-history database", async () => {
  const directory = await mkdtemp(join(tmpdir(), "harvester-ledger-path-"))
  try {
    const filename = await resolveLedgerSqliteFilename({
      tradingMode: "testnet",
      env: { HARVESTER_DATABASE_DIRECTORY: directory },
    })
    assert.equal(basename(filename), "ledger.db")
    assert.equal(filename.includes(join("testnet", "ledger.db")), true)
    assert.notEqual(filename, join(directory, "testnet", "harvester.db"))
  } finally {
    await rm(directory, { recursive: true,
force: true })
  }
})

it("rejects TESTNET and LIVE Ledger paths that alias the same filesystem file", async () => {
  const directory = await mkdtemp(join(tmpdir(), "harvester-ledger-alias-"))
  const env = { HARVESTER_DATABASE_DIRECTORY: directory }
  try {
    const testnetFilename = await resolveLedgerSqliteFilename({
      tradingMode: "testnet",
      env,
    })
    const liveFilename = join(directory, "production", "ledger.db")
    await writeFile(testnetFilename, "ledger")
    await link(testnetFilename, liveFilename)
    await assert.rejects(
      () => resolveLedgerSqliteFilename({ tradingMode: "testnet",
env }),
      /separate, safe Harvester persistence database files/,
    )
  } finally {
    await rm(directory, { recursive: true,
force: true })
  }
})

it("rejects a Ledger database symbolic link", async () => {
  const directory = await mkdtemp(join(tmpdir(), "harvester-ledger-symlink-"))
  const env = { HARVESTER_DATABASE_DIRECTORY: directory }
  try {
    const filename = await resolveLedgerSqliteFilename({
      tradingMode: "testnet",
      env,
    })
    const target = join(directory, "external-ledger.db")
    await writeFile(target, "ledger")
    await rm(filename, { force: true })
    await symlink(target, filename)
    await assert.rejects(
      () => resolveLedgerSqliteFilename({ tradingMode: "testnet",
env }),
      /separate, safe Harvester persistence database files/,
    )
  } finally {
    await rm(directory, { recursive: true,
force: true })
  }
})
