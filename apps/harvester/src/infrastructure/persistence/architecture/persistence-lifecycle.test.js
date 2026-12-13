import assert from "node:assert/strict"
import { it } from "node:test"
import { createPersistenceLifecycle } from "./persistence-lifecycle.js"

it("closes persistence resources in reverse registration order and only once", async () => {
  const calls = []
  const lifecycle = createPersistenceLifecycle()
  lifecycle.register({ name: "database", close: async () => calls.push("database") })
  lifecycle.register({ name: "observer", close: async () => calls.push("observer") })

  const first = await lifecycle.closeAll()
  const second = await lifecycle.closeAll()
  assert.deepEqual(first, [])
  assert.deepEqual(second, [])
  assert.deepEqual(calls, ["observer", "database"])
  assert.deepEqual(lifecycle.getStatus(), [
    { name: "database", state: "closed" },
    { name: "observer", state: "closed" },
  ])
})

it("continues closing later resources after one resource fails", async () => {
  const calls = []
  const failure = new Error("observer close failed")
  const lifecycle = createPersistenceLifecycle()
  lifecycle.register({ name: "database", close: async () => calls.push("database") })
  lifecycle.register({ name: "observer", close: async () => { calls.push("observer"); throw failure } })

  const errors = await lifecycle.closeAll()
  assert.deepEqual(calls, ["observer", "database"])
  assert.deepEqual(errors, [failure])
  assert.equal(lifecycle.getStatus()[1].state, "failed")
})

it("rejects duplicate or invalid resource registrations", () => {
  const lifecycle = createPersistenceLifecycle()
  lifecycle.register({ name: "database", close: async () => {} })
  assert.throws(() => lifecycle.register({ name: "database", close: async () => {} }), /already registered/)
  assert.throws(() => lifecycle.register({ name: "observer" }), /close function/)
})

it("marks a resource failed when its drain reports contained errors", async () => {
  const failure = new Error("observer drain was incomplete")
  const lifecycle = createPersistenceLifecycle()
  lifecycle.register({
    name: "observer",
    close: async () => [failure],
  })
  const errors = await lifecycle.closeAll()
  assert.deepEqual(errors, [failure])
  assert.equal(lifecycle.getStatus()[0].state, "failed")
})
