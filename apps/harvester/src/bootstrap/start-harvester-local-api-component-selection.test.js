import assert from "node:assert/strict"
import test from "node:test"

import { startHarvesterLocalApi } from "./start-harvester-local-api.js"
import { initializeOptionalYoutubeManager } from "../youtube-manager/bootstrap/initialize-optional-youtube-manager.js"

test("does not initialize YouTube persistence or register its API routes when disabled", async () => {
  let featureInitializationCount = 0
  let serverInput
  const api = {
    address: {
      address: "127.0.0.1",
      port: 4201,
    },
    close: async () => {},
  }

  const service = await startHarvesterLocalApi({
    env: { HARVESTER_YOUTUBE_MANAGER_ENABLED: "false" },
    logger: {},
    initializeYoutubeManager: ({ env, logger }) => initializeOptionalYoutubeManager({
      env,
      logger,
      createFeature: async () => {
        featureInitializationCount += 1
        throw new Error("Disabled YouTube Manager must not open its database.")
      },
    }),
    startApi: async ({ startServer }) => {
      await startServer({ environment: "testnet" })
      return api
    },
    startServer: async (input) => {
      serverInput = input
      return api
    },
  })

  assert.equal(featureInitializationCount, 0,
    "A disabled YouTube Manager must not create its SQLite database or initialize repositories.")
  assert.equal(Object.hasOwn(serverInput, "additionalRequestHandler"), false,
    "A disabled YouTube Manager must not register its HTTP routes on the shared listener.")
  await service.close()
})

test("rejects invalid YouTube Manager enablement before starting the local API", async () => {
  let apiStartCount = 0
  await assert.rejects(
    startHarvesterLocalApi({
      env: { HARVESTER_YOUTUBE_MANAGER_ENABLED: "yes" },
      initializeYoutubeManager: ({ env }) => initializeOptionalYoutubeManager({ env }),
      startApi: async () => {
        apiStartCount += 1
        return {
          address: null,
          close: async () => {},
        }
      },
    }),
    (error) => error.code === "HARVESTER_COMPONENT_CONFIGURATION_INVALID" &&
      error.context.setting === "HARVESTER_YOUTUBE_MANAGER_ENABLED",
  )
  assert.equal(apiStartCount, 0,
    "Invalid component configuration must fail before any API listener is started.")
})
