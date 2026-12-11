import assert from "node:assert/strict"
import test from "node:test"
import { EventBus } from "@coinzilla/event-bus"
import { startTradingHistoryApi } from "./start-trading-history-api.js"

function assertConservativeCatalog({ serverInput }) {
  const conservativeRegistration = serverInput.scenarioRunnerCatalog.find((strategy) =>
    strategy.strategyId === "CG-conservative")
  assert.ok(conservativeRegistration,
    "The Harvester API must publish CG-conservative beside Legacy Position Reducer for the Dashboard strategy selector.")
  assert.equal(conservativeRegistration.scenarios.length, 23,
    "The local Dashboard catalogue must expose all twenty-three Conservative domain scenarios.")
  assert.ok(serverInput.scenarioRunnerCatalog.some((strategy) => strategy.strategyId === "legacy-position-reducer"),
    "Adding Conservative must preserve the existing Legacy Position Reducer registration.")

  const adaFullCycle = conservativeRegistration.scenarios.find((scenario) =>
    scenario.id === "CON-SELL-002")
  assert.ok(adaFullCycle, "The ADA full-cycle scenario must appear in the public Dashboard catalogue.")
  assert.equal(adaFullCycle.executable, false,
    "The Linux API test has no verified sandbox launcher and must fail closed.")
  assert.equal(adaFullCycle.executionStatus, "BLOCKED")
  assert.ok(adaFullCycle.readinessReasons.length > 0,
    "The API must explain why execution is blocked on this host.")

  for (const scenario of conservativeRegistration.scenarios) {
    assert.equal(scenario.executable, false,
      `CG-conservative scenario ${scenario.id} must remain blocked without its own production-flow executor.`)
    assert.equal(scenario.executionStatus, "BLOCKED",
      `CG-conservative scenario ${scenario.id} must distinguish domain coverage from runner readiness.`)
    assert.ok(scenario.details?.inputEvents,
      `CG-conservative scenario ${scenario.id} must expose its declared event sequence to the Dashboard inspector.`)
  }

  const blockedScenario = conservativeRegistration.scenarios.find((scenario) =>
    scenario.executable === false)
  assert.ok(blockedScenario, "At least one not-yet-adapted Conservative scenario must remain blocked.")
  const blockedRun = serverInput.scenarioRunner.submit({
    strategyId: "CG-conservative",
    scenarioId: blockedScenario.id,
    input: {},
  })
  assert.equal(blockedRun.status, "Blocked",
    "The local API must refuse CG execution instead of routing a domain coverage record through the Legacy Position Reducer worker.")
}

test("serves all CG-conservative domain scenarios through the local Dashboard catalogue without enabling fake execution", async () => {
  const eventBus = new EventBus()
  let serverInput
  const service = await startTradingHistoryApi({
    eventBus,
    env: {
      TRADING_MODE: "testnet",
    },
    platform: "linux",
    logger: {
      info() {},
    },
    startServer: async (input) => {
      serverInput = input
      return {
        address: {
          address: "127.0.0.1",
          port: 4201,
        },
        close: async () => {},
      }
    },
  })

  try {
    assertConservativeCatalog({ serverInput })
  } finally {
    await service.close()
    await eventBus.close()
  }
})
