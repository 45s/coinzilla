import assert from "node:assert/strict"
import test from "node:test"
import { createHarvesterScenarioOrchestrator } from "./create-harvester-scenario-orchestrator.js"

test("executes a canonical scenario inside one production Harvester runtime and stops it", async () => {
  const lifecycle = []
  const harvester = Object.freeze({
    stop: async () => {
      lifecycle.push("stop")
    },
  })
  const scenarioContext = Object.freeze({ broker: Object.freeze({ simulationOnly: true }) })
  const harvesterOptions = Object.freeze({
    runtimeSessionId: "hsr-run-001",
    scenarioContext,
  })
  const orchestrate = createHarvesterScenarioOrchestrator({
    startHarvester: async (options) => {
      lifecycle.push(["start", options])
      assert.equal(Object.hasOwn(options, "scenarioContext"), false,
        "Scenario-only ports must not be passed into the production bootstrap options.")
      return harvester
    },
  })

  const result = await orchestrate({
    harvesterOptions,
    executeScenario: async ({ harvester: runtime, scenarioContext: receivedScenarioContext }) => {
      assert.equal(receivedScenarioContext, scenarioContext,
        "The canonical executor must receive the exact run-local simulation context.")
      assert.equal(runtime, harvester,
        "The canonical executor must receive the exact runtime created by production startHarvester().")
      lifecycle.push("execute")
      return Object.freeze({ passed: true })
    },
  })

  assert.deepEqual(result, { passed: true },
    "The orchestrator must return the canonical scenario result unchanged.")
  assert.deepEqual(lifecycle, [
    ["start", { runtimeSessionId: "hsr-run-001" }],
    "execute",
    "stop",
  ], "The production runtime must start once, execute once, and stop before completion.")
})

test("stops the production Harvester runtime when a canonical scenario fails", async () => {
  const lifecycle = []
  const scenarioError = new Error("scenario assertion failed")
  const orchestrate = createHarvesterScenarioOrchestrator({
    startHarvester: async () => ({
      stop: async () => {
        lifecycle.push("stop")
      },
    }),
  })

  await assert.rejects(
    orchestrate({
      harvesterOptions: {},
      executeScenario: async () => {
        lifecycle.push("execute")
        throw scenarioError
      },
    }),
    (error) => error === scenarioError,
    "The original scenario failure must remain the reported failure after successful runtime cleanup.",
  )
  assert.deepEqual(lifecycle, ["execute", "stop"],
    "A failed scenario must still stop the production runtime exactly once.")
})

test("does not execute a scenario when production Harvester startup fails", async () => {
  const lifecycle = []
  const startupError = new Error("broker simulation failed to connect")
  const orchestrate = createHarvesterScenarioOrchestrator({
    startHarvester: async () => {
      lifecycle.push("start")
      throw startupError
    },
  })

  await assert.rejects(
    orchestrate({
      harvesterOptions: {},
      executeScenario: async () => {
        lifecycle.push("execute")
      },
    }),
    (error) => error === startupError,
    "The startup failure must be preserved and the scenario must not run against a missing runtime.",
  )
  assert.deepEqual(lifecycle, ["start"],
    "Scenario execution must not begin when the production runtime failed to start.")
})

test("preserves both scenario and runtime cleanup failures", async () => {
  const scenarioError = new Error("scenario failed")
  const cleanupError = new Error("Harvester shutdown failed")
  const orchestrate = createHarvesterScenarioOrchestrator({
    startHarvester: async () => ({
      stop: async () => {
        throw cleanupError
      },
    }),
  })

  await assert.rejects(
    orchestrate({
      harvesterOptions: {},
      executeScenario: async () => {
        throw scenarioError
      },
    }),
    (error) => error instanceof AggregateError &&
      error.errors[0] === scenarioError &&
      error.errors[1] === cleanupError &&
      error.message.includes("scenario failed") &&
      error.message.includes("Harvester shutdown failed"),
    "A cleanup failure must not hide either original failure or discard their diagnostics.",
  )
})
