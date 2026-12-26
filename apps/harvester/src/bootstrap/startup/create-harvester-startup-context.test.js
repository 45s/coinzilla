import assert from "node:assert/strict"
import test from "node:test"
import {
  appConfig,
  binanceEnv,
  testEventPublisher,
} from "../../../test/bootstrap/start-harvester-test-support.js"
import { createHarvesterStartupContext } from "./create-harvester-startup-context.js"

test("creates a validated startup context without recovery persistence when recovery is disabled", async () => {
  const config = {
    ...appConfig,
    components: {
      ...(appConfig.components ?? {}),
      recovery: {
        enabled: false,
      },
    },
  }
  const startup = await createHarvesterStartupContext({
    options: {
      loadConfig: async () => config,
      env: binanceEnv,
      executionSymbols: ["BTCUSDT"],
      eventPublisher: testEventPublisher,
      logger: {
        info() {},
        warn() {},
        error() {},
      },
    },
  })

  assert.equal(
    startup.operationalStateStore,
    undefined,
    "Recovery-disabled startup must not construct or inject an Operational State Store",
  )
  assert.deepEqual(
    startup.executionSymbols,
    ["BTCUSDT"],
    "Startup context must preserve the explicitly configured current-session execution markets",
  )
  assert.equal(
    typeof startup.evaluateStrategy,
    "function",
    "Startup context must expose the configured strategy evaluator to runtime composition",
  )
})
