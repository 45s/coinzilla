import { lstat } from "node:fs/promises"
import { dirname, join } from "node:path"
import {
  assertHarvesterDatabaseIsolation,
  resolveHarvesterDatabaseFilename,
} from "../../persistence/infrastructure/resolve-harvester-database-filename.js"

async function readFileIdentity({ filename } = {}) {
  try {
    const stats = await lstat(filename)
    if (stats.isSymbolicLink() || !stats.isFile()) {
      throw new Error("Harvester persistence databases must be regular files, not symbolic links")
    }
    return stats
  } catch (error) {
    if (error?.code === "ENOENT") {
      return null
    }
    throw error
  }
}

function assertDistinctDatabaseFiles({ files } = {}) {
  for (let index = 0; index < files.length; index += 1) {
    for (let otherIndex = index + 1; otherIndex < files.length; otherIndex += 1) {
      const current = files[index]
      const other = files[otherIndex]
      if (!current.stats || !other.stats) {
        continue
      }
      if (current.stats.dev === other.stats.dev && current.stats.ino === other.stats.ino) {
        throw new Error(
          `Harvester ${current.label} and ${other.label} databases must not reference the same filesystem object`,
        )
      }
    }
  }
}

/**
 * Resolve the Ledger SQLite file while proving it is isolated from both
 * environments' trading-history databases and the other Ledger environment.
 *
 * @param {{tradingMode: string, env?: object}} input
 * @returns {Promise<string>}
 */
export async function resolveLedgerSqliteFilename({ tradingMode, env = process.env } = {}) {
  await assertHarvesterDatabaseIsolation({
    tradingMode,
    env,
  })
  const testnetHistoryFilename = resolveHarvesterDatabaseFilename({
    tradingMode: "testnet",
    env,
  })
  const liveHistoryFilename = resolveHarvesterDatabaseFilename({
    tradingMode: "live",
    env,
  })
  const files = [
    {
      label: "TESTNET trading-history",
      filename: testnetHistoryFilename,
    },
    {
      label: "LIVE trading-history",
      filename: liveHistoryFilename,
    },
    {
      label: "TESTNET Ledger",
      filename: join(dirname(testnetHistoryFilename), "ledger.db"),
    },
    {
      label: "LIVE Ledger",
      filename: join(dirname(liveHistoryFilename), "ledger.db"),
    },
  ]
  try {
    const identities = await Promise.all(files.map(async (file) => ({
      ...file,
      stats: await readFileIdentity({ filename: file.filename }),
    })))
    assertDistinctDatabaseFiles({ files: identities })
  } catch (cause) {
    throw new Error("Unable to establish separate, safe Harvester persistence database files", { cause })
  }
  return files[tradingMode === "live" ? 3 : 2].filename
}
