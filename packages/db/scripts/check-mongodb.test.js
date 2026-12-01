import assert from "node:assert/strict"
import test from "node:test"

import { runCrudChecks } from "./check-mongodb.js"

test("MongoDB diagnostic exercises every CRUD method and reports missing records", async () => {
  const calls = []
  const output = []
  const errors = []
  const record = {
    id: "probe-1",
    status: "created",
  }
  const updatedRecord = {
    id: "probe-1",
    status: "updated",
  }
  let readCount = 0

  const database = {
    async create(input) {
      calls.push(["create", input])
      return record
    },
    async readOne(input) {
      calls.push(["readOne", input])
      readCount += 1
      return readCount === 1 ? record : null
    },
    async readMany(input) {
      calls.push(["readMany", input])
      return [updatedRecord]
    },
    async update(input) {
      calls.push(["update", input])
      return calls.filter(([operation]) => operation === "update").length === 1
        ? updatedRecord
        : null
    },
    async delete(input) {
      calls.push(["delete", input])
      return true
    },
  }

  await runCrudChecks({
    database,
    collection: "db_health_checks",
    write: (message) => output.push(message),
    writeError: (message) => errors.push(message),
    createId: () => "probe-1",
  })

  assert.deepEqual(
    calls.map(([operation]) => operation),
    ["create", "readOne", "update", "readMany", "delete", "readOne", "readOne", "update"],
    "the diagnostic must exercise create, read, update, list, delete, post-delete read, missing read and missing update in order",
  )
  assert.ok(output.some((line) => line.includes("create") && line.includes("OK")), "successful create must be logged")
  assert.ok(output.some((line) => line.includes("readMany") && line.includes("1")), "list results must be logged")
  assert.ok(output.some((line) => line.includes("delete") && line.includes("OK")), "successful delete must be logged")
  assert.ok(output.some((line) => line.includes("readOne after delete") && line.includes("null")), "the deleted record must be confirmed absent")
  assert.equal(calls[6][1].id, "probe-1", "the expected missing read must use the deleted record identifier")
  assert.equal(calls[7][1].id, "probe-1", "the expected missing update must use the deleted record identifier")
  assert.ok(errors.some((line) => line.includes("readOne") && line.includes("not found")), "missing read must be logged as an expected error")
  assert.ok(errors.some((line) => line.includes("update") && line.includes("not found")), "missing update must be logged as an expected error")
})


test("MongoDB diagnostic attempts cleanup when a CRUD step fails", async () => {
  const calls = []
  const output = []
  const errors = []
  const database = {
    async create(input) {
      calls.push(["create", input])
      return {
        id: "probe-failure",
        status: "created",
      }
    },
    async readOne(input) {
      calls.push(["readOne", input])
      throw new Error("simulated read failure")
    },
    async delete(input) {
      calls.push(["delete", input])
      return true
    },
  }

  await assert.rejects(
    runCrudChecks({
      database,
      collection: "db_health_checks",
      write: (message) => output.push(message),
      writeError: (message) => errors.push(message),
      createId: () => "probe-failure",
    }),
    /simulated read failure/,
    "a failed CRUD operation must remain the diagnostic failure",
  )

  assert.deepEqual(
    calls.map(([operation]) => operation),
    ["create", "readOne", "delete"],
    "the diagnostic must attempt to delete its disposable record after a failed read",
  )
  assert.ok(output.includes("OK cleanup: removed the disposable probe record"), "successful failure-path cleanup must be logged")
  assert.equal(errors.length, 0, "successful cleanup must not be logged as a cleanup failure")
})


test("MongoDB diagnostic cleans up when create fails after an ambiguous write", async () => {
  const calls = []
  const createFailure = new Error("connection lost after create was sent")
  const cleanupFailure = new Error("cleanup connection lost")
  const database = {
    async create(input) {
      calls.push(["create", input])
      throw createFailure
    },
    async delete(input) {
      calls.push(["delete", input])
      throw cleanupFailure
    },
  }

  await assert.rejects(
    runCrudChecks({
      database,
      collection: "db_health_checks",
      write: () => {},
      writeError: () => {},
      createId: () => "probe-ambiguous",
    }),
    (error) => error === createFailure,
    "an ambiguous create failure must remain primary when cleanup also fails",
  )

  assert.deepEqual(
    calls.map(([operation]) => operation),
    ["create", "delete"],
    "the diagnostic must attempt cleanup even when create rejects after a possible server-side write",
  )
})
