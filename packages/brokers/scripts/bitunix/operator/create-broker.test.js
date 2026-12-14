import assert from "node:assert/strict"
import test from "node:test"
import { createOperatorBroker } from "./create-broker.js"

test("creates read-only and mutation-enabled operator brokers with explicit gates", () => {
  const constructions = []
  class BrokerDouble {
    constructor(options) {
      constructions.push(options)
    }
  }
  const credentials = {
    apiKey: "test-key",
    apiSecret: "test-secret",
  }
  const dependencies = { restClientFactory: () => ({}) }
  createOperatorBroker({
    credentials,
    allowLiveOrderMutations: false,
    BrokerClass: BrokerDouble,
  })
  createOperatorBroker({
    credentials,
    allowLiveOrderMutations: true,
    dependencies,
    BrokerClass: BrokerDouble,
  })
  assert.equal(constructions[0].providerOptions.allowLiveOrderMutations, false, "read-only operator brokers must keep LIVE mutations disabled")
  assert.equal(constructions[1].providerOptions.allowLiveOrderMutations, true, "mutation-enabled brokers must require the explicit true gate")
  assert.equal(constructions[1].providerOptions.dependencies, dependencies, "injected broker dependencies must reach the facade unchanged")
  assert.equal(constructions[0].tradingMode, "live", "operator brokers must preserve the explicit LIVE environment")
})

test("requires parsed credentials and an explicit mutation permission", () => {
  assert.throws(
    () => createOperatorBroker({
      allowLiveOrderMutations: false,
    }),
    /credentials/,
    "operator broker construction must reject missing parsed credentials",
  )
  assert.throws(
    () => createOperatorBroker({
      credentials: {
        apiKey: "key",
        apiSecret: "secret",
      },
    }),
    /explicit mutation permission/,
    "operator broker construction must reject an omitted mutation permission",
  )
})
