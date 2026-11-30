// Run from apps/harvester:
// node --env-file=.env.development ../../packages/db/scripts/check-mongodb.js
import { createDatabase, createMongoProvider } from "../src/index.js"

const uri = process.env.HARVESTER_LEDGER_MONGODB_URI
const databaseName = process.env.HARVESTER_LEDGER_MONGODB_DATABASE ?? "coinzilla_ledger"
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
    process.stdout.write("Connection successful. Checking read access to Ledger collections...\n")
    await checkCollections({ database })
    process.stdout.write("MongoDB Ledger database check passed. No data was written.\n")
  } catch (error) {
    process.stderr.write("MongoDB Ledger database check failed. Cause chain:\n")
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

await main()
