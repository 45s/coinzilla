import assert from "node:assert/strict"
import test from "node:test"

import {
  BROKER_CAPABILITY_STATUSES,
  BROKER_CAPABILITY_TYPES,
} from "@coinzilla/entities"
import { Broker } from "../index.js"

const providerConfigurations = [
  {
    provider: "binance",
    product: "spot",
    tradingMode: "testnet",
    supportedModes: ["testnet", "live"],
  },
  {
    provider: "bitunix",
    product: "spot",
    tradingMode: "live",
    supportedModes: ["live"],
  },
  {
    provider: "bitunix-futures",
    product: "futures",
    tradingMode: "live",
    supportedModes: ["live"],
  },
]

function createProviderBroker(configuration) {
  return new Broker({
    provider: configuration.provider,
    apiKey: "offline-capability-matrix-key",
    apiSecret: "offline-capability-matrix-secret",
    tradingMode: configuration.tradingMode,
  })
}

function assertCapabilityEvidence({ broker, capability, provider }) {
  assert.ok(
    BROKER_CAPABILITY_STATUSES.includes(capability.status),
    `${provider} ${capability.type} must resolve to a canonical capability status`,
  )

  if (capability.status === "SUPPORTED") {
    assert.equal(typeof capability.method, "string", `${provider} ${capability.type} must name its implemented method`)
    assert.equal(typeof capability.guarantee, "string", `${provider} ${capability.type} must state its evidence-backed guarantee`)
    if (capability.method !== "UserDataSession") {
      assert.equal(
        typeof broker[capability.method],
        "function",
        `${provider} ${capability.type} declares ${capability.method}, but the public provider adapter does not implement it`,
      )
    }
    return
  }

  assert.equal(
    typeof capability.reason,
    "string",
    `${provider} ${capability.type} must explain why support is not claimed`,
  )
}

function assertMutationPrerequisites({ capabilities, provider }) {
  for (const type of ["PLACE_LIMIT_ORDER", "PLACE_MARKET_ORDER", "CANCEL_ORDER", "CANCEL_ALL_ORDERS"]) {
    const capability = capabilities.getCapability({ type })
    if (capability.status === "SUPPORTED") {
      assert.ok(
        Array.isArray(capability.conditions) && capability.conditions.length > 0,
        `${provider} ${type} must declare explicit mutation prerequisites`,
      )
    }
  }
}

function assertProviderCapabilityMatrix({ configuration }) {
  const broker = createProviderBroker(configuration)
  const { capabilities } = broker
  const declaredTypes = capabilities.capabilities.map(({ type }) => type)
  const expectedProvider = configuration.provider === "bitunix-futures" ? "bitunix" : configuration.provider

  assert.equal(capabilities.provider, expectedProvider)
  assert.equal(capabilities.product, configuration.product)
  assert.equal(capabilities.environment.selectedMode, configuration.tradingMode)
  assert.deepEqual(capabilities.environment.supportedModes, configuration.supportedModes)
  assert.equal(Object.isFrozen(capabilities), true)
  assert.equal(Object.isFrozen(capabilities.capabilities), true)
  assert.equal(new Set(declaredTypes).size, declaredTypes.length)

  for (const type of BROKER_CAPABILITY_TYPES) {
    const capability = capabilities.getCapability({ type })
    if (!declaredTypes.includes(type)) {
      assert.equal(
        capability.status,
        "UNKNOWN",
        `${configuration.provider} omitted ${type}; omission must remain UNKNOWN rather than being inferred as unsupported`,
      )
      continue
    }
    assertCapabilityEvidence({
      broker,
      capability,
      provider: configuration.provider,
    })
  }

  assertMutationPrerequisites({
    capabilities,
    provider: configuration.provider,
  })
}

test("every provider publishes a complete, evidence-backed common capability matrix", () => {
  for (const configuration of providerConfigurations) {
    assertProviderCapabilityMatrix({ configuration })
  }
})

test("market-stream health support is explicit and evidence-backed per implemented provider product", () => {
  const expectedStatuses = {
    "binance:spot": "SUPPORTED",
    "bitunix:spot": "UNSUPPORTED",
    "bitunix-futures:futures": "UNSUPPORTED",
  }
  const configuredProducts = providerConfigurations.map(({ provider, product }) => `${provider}:${product}`).sort()
  assert.deepEqual(configuredProducts, Object.keys(expectedStatuses).sort())

  for (const configuration of providerConfigurations) {
    const broker = createProviderBroker(configuration)
    const capability = broker.capabilities.getCapability({
      type: "OBSERVE_MARKET_STREAM_HEALTH",
    })
    const key = `${configuration.provider}:${configuration.product}`
    assert.equal(capability.status, expectedStatuses[key], `${key} must explicitly declare health support`)
    if (capability.status === "SUPPORTED") {
      assert.equal(capability.method, "subscribeForPrices")
      assert.match(capability.guarantee, /exchange-neutral health snapshots/i)
      continue
    }
    assert.ok(capability.reason, `${key} must explain why health support is not claimed.`)
  }
})
