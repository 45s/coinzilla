import { createHash } from "node:crypto"

import { createMigration } from "../../domain/entities/migration.js"
import { findPendingMigrations } from "../../domain/services/migration-history.js"

function isThenable(value) {
  return value !== null
    && (typeof value === "object" || typeof value === "function")
    && typeof value.then === "function"
}

function compareMigrationVersions(...migrations) {
  const [left, right] = migrations
  return left.version - right.version
}

function createMigrationChecksum({ up, checksumSource }) {
  const callbackSource = Function.prototype.toString.call(up)
  const source = checksumSource === undefined
    ? callbackSource
    : `${callbackSource}\n${checksumSource}`
  return createHash("sha256").update(source).digest("hex")
}

function validateMigrations(migrations) {
  if (!Array.isArray(migrations)) {
    throw new TypeError("SQLite migrations must be an array")
  }

  const versions = new Set()
  const names = new Set()

  return migrations
    .map((definition) => {
      if (!definition || typeof definition !== "object") {
        throw new TypeError("Each SQLite migration must be an object")
      }

      const { checksumSource } = definition
      const migration = createMigration(definition)
      if (
        definition.checksumSource !== undefined
        && typeof definition.checksumSource !== "string"
      ) {
        throw new TypeError("Migration checksumSource must be a string when provided")
      }
      if (versions.has(migration.version)) {
        throw new TypeError("SQLite migrations must have unique positive integer versions")
      }
      if (names.has(migration.name)) {
        throw new TypeError("SQLite migration names must be non-empty and unique")
      }

      versions.add(migration.version)
      names.add(migration.name)
      return Object.freeze({
        ...migration,
        ...(checksumSource === undefined ? {} : { checksumSource }),
        checksum: createMigrationChecksum({
          ...migration,
          checksumSource,
        }),
      })
    })
    .sort(compareMigrationVersions)
}

function ensureMigrationChecksumColumn({
  transaction,
  historyTable,
}) {
  const columns = transaction.prepare(`PRAGMA table_info("${historyTable}")`).all()
  const hasChecksumColumn = columns.some(({ name }) => name === "checksum")

  if (!hasChecksumColumn) {
    transaction.exec(`ALTER TABLE "${historyTable}" ADD COLUMN checksum TEXT DEFAULT 'legacy-unverified'`)
  }
}

/**
 * Apply ordered, synchronous SQL migrations atomically.
 *
 * Applied migration checksums identify the source text of each synchronous
 * migration callback. Legacy history rows retain an explicit unverified marker because
 * their original implementation cannot be reconstructed safely.
 *
 * @param {{database: {exec: Function, transaction: Function}, migrations: Array<{version: number, name: string, up: (transaction: {exec: Function, prepare: Function}) => void, checksumSource?: string}>, historyTable?: string}} options
 * @returns {Promise<number[]>} Newly applied migration versions.
 */
export async function migrateSqliteDatabase({ database, migrations, historyTable = "schema_migrations" }) {
  if (typeof historyTable !== "string" || !/^[A-Za-z][A-Za-z0-9_]*$/.test(historyTable)) {
    throw new TypeError("SQLite migration history table name is invalid")
  }
  const orderedMigrations = validateMigrations(migrations)

  database.exec(`
    CREATE TABLE IF NOT EXISTS "${historyTable}" (
      version INTEGER PRIMARY KEY CHECK (version > 0),
      name TEXT NOT NULL UNIQUE,
      applied_at TEXT NOT NULL,
      checksum TEXT NOT NULL
    )
  `)

  return database.transaction((transaction) => {
    ensureMigrationChecksumColumn({
      transaction,
      historyTable,
    })

    const appliedMigrations = transaction
      .prepare(`SELECT version, name, checksum FROM "${historyTable}" ORDER BY version`)
      .all()
    const pendingMigrations = findPendingMigrations(
      orderedMigrations,
      appliedMigrations,
    )
    const insertMigration = transaction.prepare(
      `INSERT INTO "${historyTable}" (version, name, applied_at, checksum) VALUES (?, ?, ?, ?)`,
    )
    const newlyApplied = []

    for (const migration of pendingMigrations) {
      const result = migration.up(transaction)
      if (isThenable(result)) {
        Promise.resolve(result).catch(() => {})
        throw new TypeError("SQLite migration up functions must be synchronous")
      }

      insertMigration.run(
        migration.version,
        migration.name,
        new Date().toISOString(),
        migration.checksum,
      )
      newlyApplied.push(migration.version)
    }

    return newlyApplied
  })
}
