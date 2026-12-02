import test from "node:test"
import assert from "node:assert/strict"
import { createScenarioRunnerHost } from "./create-scenario-runner-host.js"

const INPUT_SCHEMA = Object.freeze({
  type: "object",
  properties: {
    symbol: { type: "string" },
  },
  required: ["symbol"],
  additionalProperties: false,
})

function createScenario({ id, defaultInput, input }) {
  return {
    id,
    name: id,
    layer: "APPLICATION",
    status: "ACTIVE",
    executionStatus: "EXECUTABLE",
    executable: true,
    inputSchema: INPUT_SCHEMA,
    ...(defaultInput === undefined ? {} : { defaultInput }),
    ...(input === undefined ? {} : { input }),
  }
}

function createHost({ scenarios }) {
  return createScenarioRunnerHost({
    adapters: [{
      strategyId: "HSR-default-input-test",
      executionMode: "simulation-only",
      simulationBoundaryVerified: true,
      execute: async () => ({
        passed: true,
        trace: [],
      }),
      cancel: async () => true,
    }],
    strategyRegistrations: [{
      strategyId: "HSR-default-input-test",
      strategyName: "HSR default input test",
      scenarios,
    }],
  })
}

test("Scenario Runner catalog preserves canonical defaultInput and falls back to input", async () => {
  const canonicalDefault = { symbol: "BTCUSDT" }
  const legacyInput = { symbol: "ETHUSDT" }
  const fallbackInput = { symbol: "DOGEUSDT" }
  const host = createHost({
    scenarios: [
      createScenario({
        id: "DEFAULT-INPUT-PREFERRED",
        defaultInput: canonicalDefault,
        input: legacyInput,
      }),
      createScenario({
        id: "INPUT-FALLBACK",
        input: fallbackInput,
      }),
    ],
  })

  try {
    const [preferred, fallback] = host.catalog[0].scenarios
    assert.deepEqual(preferred.defaultInput, canonicalDefault,
      "The public DSR/HSR catalogue must prefer the canonical defaultInput field.")
    assert.notStrictEqual(preferred.defaultInput, canonicalDefault,
      "The catalogue must clone caller-owned default input.")
    assert.ok(Object.isFrozen(preferred.defaultInput),
      "The canonical default input snapshot must be immutable.")
    assert.deepEqual(fallback.defaultInput, fallbackInput,
      "Existing Conservative-style input fields must remain supported as the default input.")
    assert.notStrictEqual(fallback.defaultInput, fallbackInput,
      "Fallback input must also be cloned before it is exposed.")
  } finally {
    await host.runner.close()
  }
})
