import { createHash, randomUUID } from "node:crypto"
import { lstat } from "node:fs/promises"
import { pathToFileURL } from "node:url"
import { createDatabase, createMongoProvider, createSqliteDatabase, createSqliteProvider } from "@coinzilla/db"
import { resolveLedgerSqliteFilename } from "../src/persistence/infrastructure/resolve-ledger-sqlite-filename.js"

/** Collections included in an offline Ledger provider migration. */
export const LEDGER_PROVIDER_MIGRATION_COLLECTIONS = Object.freeze([
  "ledger_executions",
  "ledger_orders",
  "ledger_history_sync_cursors",
  "ledger_sync_status",
])
const PAGE_SIZE = 500

function stableSerialize(value) {
  if (Array.isArray(value)) {
    return `[${value.map(stableSerialize).join(",")}]`
  }
  if (value !== null && typeof value === "object") {
    return `{${Object.keys(value).sort().map((key) =>
      `${JSON.stringify(key)}:${stableSerialize(value[key])}`).join(",")}}`
  }
  return JSON.stringify(value)
}

async function* iterateCollection({ database, collection }) {
  let offset = 0
  while (true) {
    const page = await database.readMany({
      collection,
      query: {
        sort: [{ field: "id",
direction: "asc" }],
        limit: PAGE_SIZE,
        offset,
      },
    })
    if (!Array.isArray(page)) {
      throw new TypeError(`Ledger migration provider returned an invalid page for ${collection}`)
    }
    for (const record of page) {
      if (!record || typeof record.id !== "string" || record.id.trim() === "") {
        throw new TypeError(`Ledger migration encountered a record without a stable ID in ${collection}`)
      }
      yield record
    }
    if (page.length < PAGE_SIZE) {
      break
    }
    offset += page.length
  }
}

async function snapshotCollection({ database, collection }) {
  const hash = createHash("sha256")
  let count = 0
  let previousId = null
  for await (const record of iterateCollection({ database,
collection })) {
    if (previousId !== null && previousId >= record.id) {
      throw new TypeError(`Ledger migration provider returned non-unique or unordered IDs in ${collection}`)
    }
    previousId = record.id
    hash.update(stableSerialize(record))
    hash.update("\n")
    count += 1
  }
  return {
    count,
    checksum: hash.digest("hex"),
  }
}

async function copyCollection({ sourceDatabase, targetDatabase, collection }) {
  const counts = {
    inserted: 0,
    alreadyPresent: 0,
  }
  for await (const sourceRecord of iterateCollection({
    database: sourceDatabase,
    collection,
  })) {
    const outcome = await copyRecord({
      sourceRecord,
      targetDatabase,
      collection,
    })
    if (outcome === "inserted") {counts.inserted += 1}
    else {counts.alreadyPresent += 1}
  }
  return counts
}

function assertSameSnapshot({ expected, actual, collection, stage }) {
  if (expected.count !== actual.count || expected.checksum !== actual.checksum) {
    const error = new Error(`Ledger migration ${stage} verification failed for ${collection}`)
    error.code = "LEDGER_PROVIDER_MIGRATION_INTEGRITY_MISMATCH"
    error.context = {
      collection,
      expectedCount: expected.count,
      actualCount: actual.count,
      expectedChecksum: expected.checksum,
      actualChecksum: actual.checksum,
      stage,
    }
    throw error
  }
}

async function copyRecord({ sourceRecord, targetDatabase, collection }) {
  if (!sourceRecord || typeof sourceRecord.id !== "string" || sourceRecord.id.trim() === "") {
    throw new TypeError(`Ledger migration encountered a record without a stable ID in ${collection}`)
  }
  const existing = await targetDatabase.readOne({
    collection,
    id: sourceRecord.id,
  })
  if (existing) {
    if (stableSerialize(existing) !== stableSerialize(sourceRecord)) {
      const error = new Error(`Ledger migration found conflicting target data for ${collection}/${sourceRecord.id}`)
      error.code = "LEDGER_PROVIDER_MIGRATION_IDENTITY_CONFLICT"
      error.context = { collection,
id: sourceRecord.id }
      throw error
    }
    return "already_present"
  }
  try {
    await targetDatabase.create({
      collection,
      record: sourceRecord,
    })
    return "inserted"
  } catch (cause) {
    const concurrent = await targetDatabase.readOne({
      collection,
      id: sourceRecord.id,
    })
    if (concurrent && stableSerialize(concurrent) === stableSerialize(sourceRecord)) {
      return "already_present"
    }
    const error = new Error(`Ledger migration could not create ${collection}/${sourceRecord.id}`, { cause })
    error.code = "LEDGER_PROVIDER_MIGRATION_WRITE_FAILED"
    error.context = { collection,
id: sourceRecord.id }
    throw error
  }
}

/**
 * Copy the complete Ledger record contract without mutating or deleting source data.
 * The operation is resumable: identical existing target records are accepted, while
 * conflicting IDs or target-only records fail verification. Memory use is bounded by
 * one provider page at a time.
 *
 * @param {{sourceDatabase: object, targetDatabase: object, collections?: string[]}} input
 * @returns {Promise<object>}
 */
export async function migrateLedgerProvider({
  sourceDatabase,
  targetDatabase,
  collections = LEDGER_PROVIDER_MIGRATION_COLLECTIONS,
} = {}) {
  if (sourceDatabase === targetDatabase) {
    throw new TypeError("Ledger migration requires distinct source and target database instances")
  }
  const sourceSnapshots = new Map()
  const counts = new Map()

  // Snapshot every source collection before writing anything to the target.
  for (const collection of collections) {
    sourceSnapshots.set(collection, await snapshotCollection({
      database: sourceDatabase,
      collection,
    }))
  }

  for (const collection of collections) {
    counts.set(collection, await copyCollection({
      sourceDatabase,
      targetDatabase,
      collection,
    }))
  }

  const summary = []
  // Verify both stores after all writes; source stability covers the full copy.
  for (const collection of collections) {
    const expected = sourceSnapshots.get(collection)
    const sourceAfter = await snapshotCollection({
      database: sourceDatabase,
      collection,
    })
    const targetAfter = await snapshotCollection({
      database: targetDatabase,
      collection,
    })
    assertSameSnapshot({
      expected,
      actual: sourceAfter,
      collection,
      stage: "source-stability",
    })
    assertSameSnapshot({
      expected,
      actual: targetAfter,
      collection,
      stage: "target-integrity",
    })
    summary.push(Object.freeze({
      collection,
      count: expected.count,
      ...counts.get(collection),
      checksum: expected.checksum,
    }))
  }
  return Object.freeze({
    complete: true,
    collections: Object.freeze(summary),
  })
}

export function parseLedgerProviderMigrationArguments(args) {
  const values = {}
  const flags = new Set()
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index]
    if (argument === "--confirm-offline" || argument === "--confirm-source-backup") {
      flags.add(argument)
      continue
    }
    if (!["--from", "--to", "--environment"].includes(argument)) {
      throw new TypeError(`Unknown Ledger migration argument: ${argument}`)
    }
    const value = args[index + 1]
    if (!value || value.startsWith("--")) {
      throw new TypeError(`Ledger migration argument ${argument} requires a value`)
    }
    values[argument] = value
    index += 1
  }
  const sourceProvider = values["--from"]
  const targetProvider = values["--to"]
  const environment = values["--environment"]
  if (!["sqlite", "mongodb"].includes(sourceProvider) ||
      !["sqlite", "mongodb"].includes(targetProvider) ||
      sourceProvider === targetProvider) {
    throw new TypeError("Ledger migration requires distinct --from and --to providers (sqlite or mongodb)")
  }
  if (!["testnet", "live"].includes(environment)) {
    throw new TypeError("--environment must be exactly testnet or live")
  }
  if (!flags.has("--confirm-offline")) {
    throw new TypeError("Ledger migration requires --confirm-offline after all Harvester writers have been stopped")
  }
  if (!flags.has("--confirm-source-backup")) {
    throw new TypeError("Ledger migration requires --confirm-source-backup after a verified source backup has been taken")
  }
  return { sourceProvider,
targetProvider,
environment }
}

function readSqliteRecordSnapshot(database) {
  const table = database.prepare(
    "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'db_records'",
  ).get()
  if (!table) {
    const error = new Error("Ledger SQLite source does not contain the provider record table")
    error.code = "LEDGER_PROVIDER_MIGRATION_SOURCE_SCHEMA_INVALID"
    throw error
  }
  const rows = database.prepare(
    "SELECT collection, id, record FROM db_records ORDER BY collection, id",
  ).all()
  const hash = createHash("sha256")
  for (const row of rows) {
    hash.update(stableSerialize(row))
    hash.update("\0")
  }
  return {
    count: rows.length,
    checksum: hash.digest("hex"),
  }
}

/**
 * Create and integrity-check a provider-native SQLite source backup before migration.
 *
 * @param {{filename: string, createSqliteDatabaseFactory?: (options: object) => object}} input
 * @returns {Promise<string>}
 */
async function createSqliteSourceBackupSnapshot({ filename, backupFilename, factory }) {
  const source = factory({ filename })
  let snapshot
  try {
    await source.connect()
    snapshot = readSqliteRecordSnapshot(source)
    await source.backup({ destination: backupFilename })
  } finally {
    if (source.state !== "closed") {
      await source.close()
    }
  }
  return snapshot
}

function assertRegularBackupFile(stats) {
  if (stats.isSymbolicLink() || !stats.isFile()) {
    throw new Error("Ledger SQLite source backup is not a regular file")
  }
}

async function verifySqliteSourceBackup({ backupFilename, sourceSnapshot, factory }) {
  const backupStats = await lstat(backupFilename)
  assertRegularBackupFile(backupStats)
  const backup = factory({ filename: backupFilename })
  try {
    await backup.connect()
    const integrity = backup.prepare("PRAGMA integrity_check").get()
    if (integrity?.integrity_check !== "ok") {
      const error = new Error("Ledger SQLite source backup failed its integrity check")
      error.code = "LEDGER_PROVIDER_MIGRATION_BACKUP_INVALID"
      throw error
    }
    const backupSnapshot = readSqliteRecordSnapshot(backup)
    const matchesSource = sourceSnapshot.count === backupSnapshot.count
      && sourceSnapshot.checksum === backupSnapshot.checksum
    if (!matchesSource) {
      const error = new Error("Ledger SQLite source backup does not contain the exact provider records")
      error.code = "LEDGER_PROVIDER_MIGRATION_BACKUP_CONTENT_MISMATCH"
      throw error
    }
  } finally {
    if (backup.state !== "closed") {
      await backup.close()
    }
  }
}

function createSqliteBackupFailure({ error, backupFilename }) {
  const backupError = new Error(
    error instanceof Error ? error.message : String(error),
    { cause: error },
  )
  backupError.name = error?.name ?? "Error"
  backupError.code = error?.code ?? "LEDGER_PROVIDER_MIGRATION_BACKUP_FAILED"
  backupError.context = { sourceBackupFilename: backupFilename }
  return backupError
}

/**
 * Create and integrity-check a provider-native SQLite source backup before migration.
 *
 * @param {{filename: string, createSqliteDatabaseFactory?: (options: object) => object}} input
 * @returns {Promise<string>}
 */
export async function createVerifiedSqliteSourceBackup({
  filename,
  createSqliteDatabaseFactory = createSqliteDatabase,
} = {}) {
  const sourceStats = await lstat(filename)
  if (sourceStats.isSymbolicLink() || !sourceStats.isFile()) {
    throw new TypeError("Ledger SQLite migration source must be a regular file")
  }
  const backupFilename = `${filename}.pre-ledger-provider-migration.${randomUUID()}.backup`
  try {
    const sourceSnapshot = await createSqliteSourceBackupSnapshot({
      filename,
      backupFilename,
      factory: createSqliteDatabaseFactory,
    })
    await verifySqliteSourceBackup({
      backupFilename,
      sourceSnapshot,
      factory: createSqliteDatabaseFactory,
    })
    return backupFilename
  } catch (error) {
    throw createSqliteBackupFailure({ error,
backupFilename })
  }
}

async function openProviderDatabase({ providerName, role, environment, env }) {
  let provider
  if (providerName === "sqlite") {
    const filename = await resolveLedgerSqliteFilename({
      tradingMode: environment,
      env,
    })
    provider = createSqliteProvider({
      filename,
      timeout: 5_000,
    })
  } else {
    const uriName = role === "source"
      ? "HARVESTER_LEDGER_MIGRATION_SOURCE_MONGODB_URI"
      : "HARVESTER_LEDGER_MIGRATION_TARGET_MONGODB_URI"
    const uri = env[uriName] ?? (role === "source" ? env.HARVESTER_LEDGER_MONGODB_URI : undefined)
    if (typeof uri !== "string" || uri.trim() === "") {
      throw new TypeError(`${uriName} must be configured for the ${role} MongoDB provider`)
    }
    const databaseName = env[role === "source"
      ? "HARVESTER_LEDGER_MIGRATION_SOURCE_MONGODB_DATABASE"
      : "HARVESTER_LEDGER_MIGRATION_TARGET_MONGODB_DATABASE"] ?? "coinzilla_ledger"
    provider = createMongoProvider({ uri,
databaseName })
  }
  const database = createDatabase({ provider })
  await database.connect()
  return database
}

/**
 * Open both providers, run the verified copy, and close both resources.
 *
 * @param {{args?: string[], env?: object}} input
 * @returns {Promise<object>}
 */
async function createSqliteSourceBackupIfRequired({ options, env }) {
  if (options.sourceProvider !== "sqlite") {
    return null
  }
  const filename = await resolveLedgerSqliteFilename({
    tradingMode: options.environment,
    env,
  })
  return createVerifiedSqliteSourceBackup({ filename })
}

function createMigrationFailureWithBackup({ error, sourceBackupFilename }) {
  if (!sourceBackupFilename) {
    return error
  }
  const context = {}
  const contextKeys = [
    "collection",
    "id",
    "expectedCount",
    "actualCount",
    "expectedChecksum",
    "actualChecksum",
    "stage",
  ]
  for (const key of contextKeys) {
    const value = error?.context?.[key]
    if (typeof value === "string" || typeof value === "number") {
      context[key] = value
    }
  }
  context.sourceBackupFilename = sourceBackupFilename
  const migrationError = new Error(
    error instanceof Error ? error.message : String(error),
    { cause: error },
  )
  migrationError.name = error?.name ?? "Error"
  migrationError.code = error?.code
  migrationError.context = context
  return migrationError
}

async function closeMigrationDatabases({ targetDatabase, sourceDatabase }) {
  try {
    await targetDatabase?.close()
  } finally {
    await sourceDatabase?.close()
  }
}

/**
 * Open both providers, run the verified copy, and close both resources.
 *
 * @param {{args?: string[], env?: object}} input
 * @returns {Promise<object>}
 */
export async function runLedgerProviderMigration({ args = process.argv.slice(2), env = process.env } = {}) {
  const options = parseLedgerProviderMigrationArguments(args)
  const sourceBackupFilename = await createSqliteSourceBackupIfRequired({ options,
env })
  let sourceDatabase
  let targetDatabase
  try {
    sourceDatabase = await openProviderDatabase({
      providerName: options.sourceProvider,
      role: "source",
      environment: options.environment,
      env,
    })
    targetDatabase = await openProviderDatabase({
      providerName: options.targetProvider,
      role: "target",
      environment: options.environment,
      env,
    })
    const migration = await migrateLedgerProvider({
      sourceDatabase,
      targetDatabase,
    })
    return Object.freeze({
      ...migration,
      sourceProvider: options.sourceProvider,
      targetProvider: options.targetProvider,
      environment: options.environment,
      sourceBackupFilename,
    })
  } catch (error) {
    throw createMigrationFailureWithBackup({ error,
sourceBackupFilename })
  } finally {
    await closeMigrationDatabases({ targetDatabase,
sourceDatabase })
  }
}

const isDirectExecution = process.argv[1]
  && pathToFileURL(process.argv[1]).href === import.meta.url

if (isDirectExecution) {
  try {
    const result = await runLedgerProviderMigration()
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
  } catch (error) {
    const failure = {
      code: error.code ?? error.name ?? "LEDGER_PROVIDER_MIGRATION_FAILED",
      ...(error.context === undefined ? {} : { context: error.context }),
    }
    process.stderr.write(`Ledger provider migration failed: ${JSON.stringify(failure)}\n`)
    process.exitCode = 1
  }
}
