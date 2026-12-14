import assert from "node:assert/strict"
import test from "node:test"
import { createOperatorBroker } from "./create-operator-broker.js"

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
  assert.equal(constructions[0].providerOptions.allowLiveOrderMutations, false)
  assert.equal(constructions[1].providerOptions.allowLiveOrderMutations, true)
  assert.equal(constructions[1].providerOptions.dependencies, dependencies)
  assert.equal(constructions[0].tradingMode, "live")
})

test("requires parsed credentials and an explicit mutation permission", () => {
  assert.throws(
    () => createOperatorBroker({
      allowLiveOrderMutations: false,
    }),
    /credentials/,
  )
  assert.throws(
    () => createOperatorBroker({
      credentials: {
        apiKey: "key",
        apiSecret: "secret",
      },
    }),
    /explicit mutation permission/,
  )
})
