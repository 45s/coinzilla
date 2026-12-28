import assert from "node:assert/strict"
import test from "node:test"
import { EventBus } from "@coinzilla/event-bus"
import { startHarvesterLocalApi } from "../../src/bootstrap/start-harvester-local-api.js"
import { startTradingHistoryApi } from "../../src/bootstrap/trading-history/start-trading-history-api.js"

function createYoutubeManager({ close, requestHandler = () => undefined } = {}) {
  return {
    feature: {
      close,
    },
    requestHandler,
    availability: Object.freeze({
      state: "available",
      error: null,
    }),
  }
}

test("composes the optional YouTube feature and closes API resources before the feature", async () => {
  const calls = []
  const feature = createYoutubeManager({
    close: async () => calls.push("feature"),
  })
  let serverInput
  const service = await startHarvesterLocalApi({
    initializeYoutubeManager: async () => feature,
    startApi: async ({ startServer }) => startServer({ environment: "testnet" }),
    startServer: async (input) => {
      serverInput = input
      return {
        address: {
          address: "127.0.0.1",
          port: 4201,
        },
        close: async () => calls.push("api"),
      }
    },
  })

  assert.equal(serverInput.additionalRequestHandler, feature.requestHandler)
  assert.equal("youtubeManagerAvailability" in serverInput, false,
    "Trading History transport must receive only a neutral feature-handler port.")
  assert.deepEqual(service.address, {
    address: "127.0.0.1",
    port: 4201,
  })
  await service.close()
  assert.deepEqual(calls, ["api", "feature"])
})

test("preserves API startup failure when optional feature cleanup succeeds", async () => {
  const startupError = new Error("API startup failed")
  const calls = []
  await assert.rejects(
    startHarvesterLocalApi({
      initializeYoutubeManager: async () => createYoutubeManager({
        close: async () => calls.push("feature"),
      }),
      startApi: async () => { throw startupError },
    }),
    (error) => error === startupError,
  )
  assert.deepEqual(calls, ["feature"])
})

test("aggregates API startup and optional feature cleanup failures", async () => {
  const startupError = new Error("API startup failed")
  const cleanupError = new Error("optional feature cleanup failed")
  await assert.rejects(
    startHarvesterLocalApi({
      initializeYoutubeManager: async () => createYoutubeManager({
        close: async () => { throw cleanupError },
      }),
      startApi: async () => { throw startupError },
    }),
    (error) => {
      assert.ok(error instanceof AggregateError)
      assert.deepEqual(error.errors, [startupError, cleanupError])
      assert.ok(error.cause instanceof AggregateError)
      assert.deepEqual(error.cause.errors, [cleanupError])
      return true
    },
  )
})

test("attempts both API and feature cleanup and aggregates close failures", async () => {
  const apiError = new Error("API close failed")
  const featureError = new Error("optional feature close failed")
  const calls = []
  const service = await startHarvesterLocalApi({
    initializeYoutubeManager: async () => createYoutubeManager({
      close: async () => {
        calls.push("feature")
        throw featureError
      },
    }),
    startApi: async ({ startServer }) => startServer({}),
    startServer: async () => ({
      address: { port: 4201 },
      close: async () => {
        calls.push("api")
        throw apiError
      },
    }),
  })

  await assert.rejects(service.close(), (error) => {
    assert.ok(error instanceof AggregateError)
    assert.deepEqual(error.errors, [apiError, featureError])
    return true
  })
  assert.deepEqual(calls, ["api", "feature"])
})

test("supports optional resources without close methods", async () => {
  const service = await startHarvesterLocalApi({
    initializeYoutubeManager: async () => ({
      feature: null,
      availability: {
        state: "unavailable",
        error: null,
      },
    }),
    startApi: async () => ({
      address: { port: 4201 },
    }),
  })
  assert.deepEqual(service.address, { port: 4201 })
  await assert.doesNotReject(service.close())
})

test("rejects an invalid shared relational database handle before opening the API server", async () => {
  const eventBus = new EventBus()
  let serverStarted = false
  try {
    await assert.rejects(
      startTradingHistoryApi({
        database: {},
        eventBus,
        env: { TRADING_MODE: "testnet" },
        startServer: async () => {
          serverStarted = true
          return {
            address: { port: 4201 },
            close: async () => {},
          }
        },
      }),
      (error) => error.code === "HARVESTER_TRADING_HISTORY_API_DATABASE_UNAVAILABLE",
    )
    assert.equal(serverStarted, false)
  } finally {
    await eventBus.close()
  }
})
