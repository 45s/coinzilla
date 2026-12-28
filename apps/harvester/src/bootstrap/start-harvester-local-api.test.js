import assert from "node:assert/strict"
import test from "node:test"
import { startHarvesterLocalApi } from "./start-harvester-local-api.js"

function createYoutubeManager({ close, requestHandler = () => undefined } = {}) {
  return {
    feature: {
      requestHandler,
      close,
    },
    availability: {
      state: "available",
      error: null,
    },
  }
}

test("composes the API and optional YouTube feature and closes both resources", async () => {
  const calls = []
  const api = {
    address: {
      address: "127.0.0.1",
      port: 4201,
    },
    close: async () => calls.push("api"),
  }
  const feature = createYoutubeManager({
    close: async () => calls.push("youtube"),
  })
  let serverInput
  const service = await startHarvesterLocalApi({
    env: { TRADING_MODE: "testnet" },
    logger: {},
    initializeYoutubeManager: async () => feature,
    startApi: async ({ startServer }) => {
      await startServer({ environment: "testnet" })
      return api
    },
    startServer: async (input) => {
      serverInput = input
      return api
    },
  })

  assert.equal(service.address, api.address)
  assert.equal(serverInput.youtubeManagerRequestHandler, feature.feature.requestHandler)
  assert.equal(serverInput.youtubeManagerAvailability, feature.availability)
  await service.close()
  assert.deepEqual(calls, ["api", "youtube"])
})

test("continues optional feature cleanup after the API close operation fails", async () => {
  const apiError = new Error("API close failed")
  const calls = []
  const service = await startHarvesterLocalApi({
    initializeYoutubeManager: async () => createYoutubeManager({
      close: async () => calls.push("youtube"),
    }),
    startApi: async () => ({
      address: {
      address: "127.0.0.1",
      port: 4201,
    },
      close: async () => {
        calls.push("api")
        throw apiError
      },
    }),
  })

  await assert.rejects(service.close(), (error) => {
    assert.ok(error instanceof AggregateError)
    assert.deepEqual(error.errors, [apiError])
    return true
  })
  assert.deepEqual(calls, ["api", "youtube"])
})

test("reports both API and optional feature close failures", async () => {
  const apiError = new Error("API close failed")
  const featureError = new Error("YouTube close failed")
  const service = await startHarvesterLocalApi({
    initializeYoutubeManager: async () => createYoutubeManager({
      close: async () => { throw featureError },
    }),
    startApi: async () => ({
      address: {
      address: "127.0.0.1",
      port: 4201,
    },
      close: async () => { throw apiError },
    }),
  })

  await assert.rejects(service.close(), (error) => {
    assert.ok(error instanceof AggregateError)
    assert.deepEqual(error.errors, [apiError, featureError])
    return true
  })
})

test("preserves API startup failure when optional feature cleanup succeeds", async () => {
  const startupError = new Error("API startup failed")
  const calls = []
  await assert.rejects(startHarvesterLocalApi({
    initializeYoutubeManager: async () => createYoutubeManager({
      close: async () => calls.push("youtube"),
    }),
    startApi: async () => { throw startupError },
  }), (error) => error === startupError)
  assert.deepEqual(calls, ["youtube"])
})

test("aggregates API startup and optional feature cleanup failures", async () => {
  const startupError = new Error("API startup failed")
  const cleanupError = new Error("YouTube cleanup failed")
  await assert.rejects(startHarvesterLocalApi({
    initializeYoutubeManager: async () => createYoutubeManager({
      close: async () => { throw cleanupError },
    }),
    startApi: async () => { throw startupError },
  }), (error) => {
    assert.ok(error instanceof AggregateError)
    assert.deepEqual(error.errors, [startupError, cleanupError])
    assert.ok(error.cause instanceof AggregateError)
    assert.deepEqual(error.cause.errors, [cleanupError])
    return true
  })
})

test("supports API resources without close methods or optional feature resources", async () => {
  const api = {
    address: {
      address: "127.0.0.1",
      port: 4201,
    },
  }
  const service = await startHarvesterLocalApi({
    initializeYoutubeManager: async () => ({
      feature: null,
      availability: {
        state: "unavailable",
        error: null,
      },
    }),
    startApi: async () => api,
  })

  assert.equal(service.address, api.address)
  await assert.doesNotReject(service.close())
})


test("flattens nested optional feature cleanup errors and preserves the caught aggregate", async () => {
  const startupError = new Error("API startup failed")
  const firstCleanupError = new Error("first feature cleanup failed")
  const secondCleanupError = new Error("second feature cleanup failed")
  const cleanupError = new AggregateError([
    firstCleanupError,
    secondCleanupError,
  ], "optional feature cleanup failed")

  await assert.rejects(startHarvesterLocalApi({
    initializeYoutubeManager: async () => ({
      feature: {
        close: async () => { throw cleanupError },
      },
      availability: {
        state: "available",
        error: null,
      },
    }),
    startApi: async () => { throw startupError },
  }), (error) => {
    assert.ok(error instanceof AggregateError)
    assert.deepEqual(error.errors, [startupError, cleanupError])
    assert.ok(error.cause instanceof AggregateError)
    assert.deepEqual(error.cause.errors, [cleanupError])
    return true
  })
})
