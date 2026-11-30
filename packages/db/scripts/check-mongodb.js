import { randomUUID } from "node:crypto"
import { resolve } from "node:path"
import { pathToFileURL } from "node:url"

import { printCliIdentity } from "../../../scripts/cli-identity.js"
import { createDatabase, createMongoProvider } from "../src/index.js"

const uri = process.env.HARVESTER_LEDGER_MONGODB_URI
const databaseName = process.env.HARVESTER_LEDGER_MONGODB_DATABASE ?? "coinzilla_ledger"
const probeCollection = "db_health_checks"
const collections = [
  "ledger_executions",
  "ledger_orders",
  "ledger_history_sync_cursors",
  "ledger_sync_status",
]

function redact(value) {
  return String(value)
    .replace(/(mongodb(?:\+srv)?:\/\/)[^\s@]+@/giu, "$1[REDACTED]@")
    .replace(/(password\s*[:=]\s*)[^\s,;]+/giu, "$1[REDACTED]")
}

function describeError({ error, depth = 0 }) {
  if (!error || depth > 5) {
    return
  }
  const code = error.code ?? error.codeName
  const suffix = code === undefined ? "" : ` (code: ${redact(code)})`
  process.stderr.write(`  ${"  ".repeat(depth)}- ${redact(error.name ?? "Error")}: ${redact(error.message ?? error)}${suffix}\n`)
  if (error.cause) {
    describeError({
      error: error.cause,
      depth: depth + 1,
    })
  }
  if (error instanceof AggregateError) {
    for (const nestedError of error.errors) {
      if (nestedError !== error.cause) {
        describeError({
          error: nestedError,
          depth: depth + 1,
        })
      }
    }
  }
}

function assertRecord({ record, id, status, operation }) {
  if (!record || record.id !== id || record.status !== status) {
    throw new Error(`MongoDB ${operation} probe returned an unexpected record`)
  }
}

function logRecord({ operation, record, write }) {
  write(`OK ${operation}: ${JSON.stringify(record)}`)
}

async function createProbeRecord({ database, collection, id }) {
  return database.create({
    collection,
    record: { id, status: "created" },
  })
}

async function readProbeRecord({ database, collection, id, write }) {
  const record = await database.readOne({
    collection,
    id,
  })
  assertRecord({
    record,
    id,
    status: "created",
    operation: "readOne",
  })
  logRecord({
    operation: "readOne",
    record,
    write,
  })
}

async function updateProbeRecord({ database, collection, id, write }) {
  const record = await database.update({
    collection,
    id,
    changes: { status: "updated" },
  })
  assertRecord({
    record,
    id,
    status: "updated",
    operation: "update",
  })
  logRecord({
    operation: "update",
    record,
    write,
  })
}

async function listProbeRecords({ database, collection, id, write }) {
  const records = await database.readMany({
    collection,
    query: {
      filter: { id },
      limit: 10,
    },
  })
  if (!Array.isArray(records) || records.length !== 1) {
    throw new Error("MongoDB readMany probe did not return the created record")
  }
  assertRecord({
    record: records[0],
    id,
    status: "updated",
    operation: "readMany",
  })
  logRecord({
    operation: "readMany",
    record: records,
    write,
  })
}

async function deleteProbeRecord({ database, collection, id, write }) {
  const wasDeleted = await database.delete({
    collection,
    id,
  })
  if (wasDeleted !== true) {
    throw new Error("MongoDB delete probe did not remove the created record")
  }
  write(`OK delete: ${wasDeleted}`)
}

async function verifyMissingRecordBehavior({ database, collection, missingId, writeError }) {
  const missingRecord = await database.readOne({
    collection,
    id: missingId,
  })
  if (missingRecord !== null) {
    throw new Error("MongoDB readOne missing-record probe unexpectedly returned a record")
  }
  writeError(`EXPECTED ERROR readOne: record ${missingId} was not found`)

  const missingUpdate = await database.update({
    collection,
    id: missingId,
    changes: { status: "updated" },
  })
  if (missingUpdate !== null) {
    throw new Error("MongoDB update missing-record probe unexpectedly updated a record")
  }
  writeError(`EXPECTED ERROR update: record ${missingId} was not found`)
}

async function verifyDeletedRecord({ database, collection, id, write }) {
  const record = await database.readOne({
    collection,
    id,
  })
  if (record !== null) {
    throw new Error("MongoDB readOne after delete returned a record that should not exist")
  }
  write(`OK readOne after delete: ${JSON.stringify(record)}`)
}

async function runCrudWorkflow({ database, collection, id, write, state }) {
  state.createAttempted = true
  const createdRecord = await createProbeRecord({
    database,
    collection,
    id,
  })
  state.created = true
  assertRecord({
    record: createdRecord,
    id,
    status: "created",
    operation: "create",
  })
  logRecord({
    operation: "create",
    record: createdRecord,
    write,
  })
  await readProbeRecord({
    database,
    collection,
    id,
    write,
  })
  await updateProbeRecord({
    database,
    collection,
    id,
    write,
  })
  await listProbeRecords({
    database,
    collection,
    id,
    write,
  })
  await deleteProbeRecord({
    database,
    collection,
    id,
    write,
  })
  state.deleted = true
}

async function cleanupProbeRecord({ database, collection, id, writeError, write }) {
  try {
    const wasCleaned = await database.delete({
      collection,
      id,
    })
    write(wasCleaned
      ? "OK cleanup: removed the disposable probe record"
      : "OK cleanup: no disposable probe record remained")
  } catch (error) {
    writeError("ERROR cleanup: failed to remove the disposable probe record")
    throw error
  }
}

/**
 * Exercise the provider-neutral CRUD contract using one disposable record.
 *
 * @param {{database: object, collection?: string, write?: (message: string) => void, writeError?: (message: string) => void, createId?: () => string}} options
 * @returns {Promise<void>}
 */
export async function runCrudChecks({
  database,
  collection = probeCollection,
  write = (message) => process.stdout.write(`${message}\\n`),
  writeError = (message) => process.stderr.write(`${message}\\n`),
  createId = randomUUID,
} = {}) {
  const id = createId()
  const missingId = `${id}-missing`
  const state = {
    createAttempted: false,
    created: false,
    deleted: false,
  }
  let failure

  try {
    await runCrudWorkflow({
      database,
      collection,
      id,
      write,
      state,
    })
    await verifyDeletedRecord({
      database,
      collection,
      id,
      write,
    })
    await verifyMissingRecordBehavior({
      database,
      collection,
      missingId,
      writeError,
    })
  } catch (error) {
    failure = error
    throw error
  } finally {
    if (state.createAttempted && !state.deleted) {
      try {
        await cleanupProbeRecord({
          database,
          collection,
          id,
          writeError,
          write,
        })
      } catch (cleanupError) {
        if (!failure) {
          throw cleanupError
        }
      }
    }
  }
}

async function checkCollections({ database }) {
  for (const collection of collections) {
    const records = await database.readMany({
      collection,
      query: { limit: 1 },
    })
    if (!Array.isArray(records)) {
      throw new TypeError(`MongoDB read probe returned an invalid result for ${collection}`)
    }
    process.stdout.write(`  OK  ${collection} (readable; ${records.length === 0 ? "empty" : "contains data"})\n`)
  }
}

async function main() {
  if (process.argv.includes("--version")) {
    return
  }
  if (typeof uri !== "string" || uri.trim() === "") {
    process.stderr.write("MongoDB check failed: HARVESTER_LEDGER_MONGODB_URI is not set.\n")
    process.exitCode = 1
    return
  }

  let database
  try {
    const provider = createMongoProvider({
      uri,
      databaseName,
    })
    database = createDatabase({ provider })
    process.stdout.write(`Connecting to MongoDB database "${databaseName}" using @coinzilla/db...\n`)
    await database.connect()
    process.stdout.write("Connection successful. Exercising MongoDB CRUD methods...\n")
    await runCrudChecks({ database })
    process.stdout.write("CRUD checks passed. Checking read access to Ledger collections...\n")
    await checkCollections({ database })
    process.stdout.write("MongoDB database check passed. The disposable probe record was deleted.\n")
  } catch (error) {
    process.stderr.write("MongoDB database check failed. Cause chain:\n")
    describeError({ error })
    process.exitCode = 1
  } finally {
    if (database) {
      try {
        await database.close()
      } catch (error) {
        process.stderr.write("MongoDB connection cleanup failed:\n")
        describeError({ error })
        process.exitCode = 1
      }
    }
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  printCliIdentity({
    packageRoot: resolve(import.meta.dirname, ".."),
    repositoryRoot: resolve(import.meta.dirname, "../../.."),
    scriptName: "check-mongodb",
  })
  await main()
}
