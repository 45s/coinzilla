import assert from "node:assert/strict"
import test from "node:test"

import { runStorageHealthProbe } from "./ledger-storage-health-probe.js"

function createDatabase() {
  const records = new Map()
  const operations = []
  return {
    operations,
    async create({ collection, record }) {
      operations.push("create")
      records.set(`${collection}:${record.id}`, record)
      return record
    },
    async readOne({ collection, id }) {
      operations.push("read")
      return records.get(`${collection}:${id}`)
    },
    async update({ collection, id, changes }) {
      operations.push("update")
      const key = `${collection}:${id}`
      const record = {
        ...records.get(key),
        ...changes,
      }
      records.set(key, record)
      return record
    },
    async delete({ collection, id }) {
      operations.push("delete")
      return records.delete(`${collection}:${id}`)
    },
    async readMany({ collection }) {
      operations.push(`read-many:${collection}`)
      return []
    },
  }
}

test("runs the complete CRUD probe and reads every Ledger collection", async () => {
  const database = createDatabase()
  const reported = []
  const collections = await runStorageHealthProbe({
    database,
    deadline: Date.now() + 2_000,
    providerName: "sqlite",
    onOperation: (operation) => reported.push(operation),
  })

  assert.deepEqual(collections, {
    orders: false,
    positions: false,
    positionRebuilds: false,
    syncCursors: false,
    syncStatuses: false,
  })
  assert.deepEqual(reported, [
    "create",
    "read",
    "update",
    "read-after-update",
    "delete",
    "read-orders",
    "read-positions",
    "read-positionRebuilds",
    "read-syncCursors",
    "read-syncStatuses",
  ])
  assert.equal(database.operations.filter((operation) => operation === "delete").length, 1)
})

test("reports the failed CRUD operation and still attempts disposable-record cleanup", async () => {
  const database = createDatabase()
  database.create = async () => {
    throw Object.assign(new Error("provider write failed"), {
      code: "WRITE_FAILED",
    })
  }

  await assert.rejects(
    runStorageHealthProbe({
      database,
      deadline: Date.now() + 2_000,
      providerName: "mongodb",
      onOperation: () => {},
    }),
    (error) => (
      error.code === "LEDGER_MONGODB_HEALTH_PROBE_FAILED" &&
      error.operation === "create" &&
      error.cause.code === "WRITE_FAILED"
    ),
  )
  assert.ok(database.operations.includes("delete"))
})
