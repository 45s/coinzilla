import assert from "node:assert/strict"
import { it } from "node:test"
import {
  createHarvesterPersistenceProvider,
  validateHarvesterPersistenceConfig,
} from "./persistence-registry.js"
import { resolveHarvesterPersistenceConfig } from "./persistence-config.js"

it("validates all profiles before provider construction", () => {
  const config = validateHarvesterPersistenceConfig({
    config: resolveHarvesterPersistenceConfig({ env: {} }),
  })
  assert.equal(config.tradingHistory.provider, "sqlite")
  assert.equal(config.ledger.provider, "mongodb")
  assert.equal(config.operationalState.provider, "jsonl")
})

it("rejects an enabled profile whose required provider capability is missing", () => {
  const config = resolveHarvesterPersistenceConfig({
    env: { HARVESTER_LEDGER_PERSISTENCE_PROVIDER: "sqlite" },
  })
  assert.throws(() => validateHarvesterPersistenceConfig({
    config: {
      ...config,
      operationalState: {
        ...config.operationalState,
        provider: "sqlite",
      },
    },
  }), (error) => error.code === "HARVESTER_PERSISTENCE_CAPABILITY_UNSUPPORTED")
})

it("rejects disabling a required persistence profile", () => {
  const config = resolveHarvesterPersistenceConfig({ env: {} })
  assert.throws(() => validateHarvesterPersistenceConfig({
    config: {
      ...config,
      operationalState: {
        ...config.operationalState,
        enabled: false,
        required: true,
      },
    },
  }), (error) => error.code === "HARVESTER_REQUIRED_PERSISTENCE_DISABLED")
})

it("creates only the registered infrastructure adapter after capability validation", () => {
  const provider = { kind: "sqlite-adapter" }
  const result = createHarvesterPersistenceProvider({
    profileName: "ledger",
    profile: { provider: "sqlite",
enabled: true,
required: false },
    factories: { sqlite: () => provider },
  })
  assert.equal(result, provider)
  assert.throws(() => createHarvesterPersistenceProvider({
    profileName: "ledger",
    profile: { provider: "sqlite",
enabled: true,
required: false },
    factories: {},
  }), (error) => error.code === "HARVESTER_PERSISTENCE_PROVIDER_NOT_REGISTERED")
})
