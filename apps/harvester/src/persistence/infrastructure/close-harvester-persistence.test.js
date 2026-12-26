import assert from "node:assert/strict"
import { it } from "node:test"
import { closeHarvesterPersistence } from "./close-harvester-persistence.js"

it("preserves observer-before-database close order for every persistence resource", async () => {
  const calls = []
  const createObserver = (name) => ({
    async close() {
      calls.push(name)
    },
  })
  const createDatabase = (name) => ({
    state: "open",
    async close() {
      calls.push(name)
      this.state = "closed"
    },
  })
  const errors = await closeHarvesterPersistence({
    database: createDatabase("legacy-database"),
    relationalDatabase: createDatabase("relational-database"),
    legacyObserver: createObserver("legacy-observer"),
    relationalOrderObserver: createObserver("relational-order-observer"),
    fillObserver: createObserver("fill-observer"),
    runtimeErrorObserver: createObserver("runtime-error-observer"),
  })
  assert.deepEqual(errors, [])
  assert.deepEqual(calls, [
    "legacy-observer",
    "relational-order-observer",
    "fill-observer",
    "runtime-error-observer",
    "legacy-database",
    "relational-database",
  ])
})

it("continues closing remaining persistence resources after an observer fails", async () => {
  const calls = []
  const errors = await closeHarvesterPersistence({
    database: {
      state: "open",
      async close() {
        calls.push("database")
      },
    },
    legacyObserver: {
      async close() {
        calls.push("legacy-observer")
        throw new Error("observer close failed")
      },
    },
  })
  assert.equal(errors.length, 1)
  assert.equal(errors[0].cause.message, "observer close failed")
  assert.deepEqual(calls, ["legacy-observer", "database"])
})
