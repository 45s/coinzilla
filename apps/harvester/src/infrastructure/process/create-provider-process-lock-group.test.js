import assert from "node:assert/strict"
import test from "node:test"
import { createProviderProcessLockGroup } from "./create-provider-process-lock-group.js"

test("provider process-lock group retains a lock until process cleanup", async () => {
  const releaseCalls = []
  const group = createProviderProcessLockGroup({
    providers: [{ providerInstanceId: "binance:testnet:one" }],
    locks: [{
      lockScope: "binance:testnet:one",
      release: async () => {
        releaseCalls.push("one")
        return {
          ok: true,
          released: true,
        }
      },
    }],
  })

  assert.deepEqual(
    group.retainProvider("binance:testnet:one"),
    {
      ok: true,
      retained: true,
    },
    "retaining a registered provider lock must report the retained state",
  )
  const retainedRelease = await group.releaseProvider("binance:testnet:one")
  assert.equal(
    retainedRelease.ok,
    false,
    "a retained provider lock must reject provider-level release",
  )
  assert.equal(
    retainedRelease.retained,
    true,
    "a retained provider lock must report why provider-level release was rejected",
  )
  assert.equal(
    retainedRelease.errors.length,
    1,
    "a retained provider lock must provide one actionable cleanup error",
  )
  assert.deepEqual(
    releaseCalls,
    [],
    "retaining a lock must prevent its release during provider-level cleanup",
  )

  const cleanup = await group.release()

  assert.deepEqual(
    cleanup,
    {
      ok: true,
      released: true,
      previouslyRetainedProviderInstanceIds: ["binance:testnet:one"],
    },
    "process cleanup must force-release retained locks and report their prior ownership state",
  )
  assert.deepEqual(
    releaseCalls,
    ["one"],
    "process cleanup must release the retained provider lock exactly once",
  )
})

test("provider process-lock group releases providers in reverse acquisition order", async () => {
  const releaseCalls = []
  const group = createProviderProcessLockGroup({
    providers: [
      { providerInstanceId: "provider-one" },
      { providerInstanceId: "provider-two" },
    ],
    locks: [
      {
        lockScope: "provider-one",
        release: async () => {
          releaseCalls.push("provider-one")
          return {
            ok: true,
            released: true,
          }
        },
      },
      {
        lockScope: "provider-two",
        release: async () => {
          releaseCalls.push("provider-two")
          return {
            ok: true,
            released: true,
          }
        },
      },
    ],
  })

  const cleanup = await group.release()

  assert.equal(cleanup.ok, true, "all provider locks should be released successfully")
  assert.deepEqual(
    releaseCalls,
    ["provider-two", "provider-one"],
    "provider locks must be released in reverse acquisition order",
  )
})

test("provider process-lock group reports repeated release without releasing twice", async () => {
  let releaseCount = 0
  const group = createProviderProcessLockGroup({
    providers: [{ providerInstanceId: "provider-one" }],
    locks: [{
      lockScope: "provider-one",
      release: async () => {
        releaseCount += 1
        return {
            ok: true,
            released: true,
          }
      },
    }],
  })

  const first = await group.releaseProvider("provider-one")
  const second = await group.releaseProvider("provider-one")

  assert.equal(first.released, true, "the first release should release the provider lock")
  assert.equal(second.alreadyReleased, true, "a repeated release should report an already-released lock")
  assert.equal(releaseCount, 1, "an already-released provider lock must not be released again")
})
