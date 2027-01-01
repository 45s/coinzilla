import test from "node:test"
import assert from "node:assert/strict"
import {
  attachMarketDataSourceIdentity,
  resolveMarketDataSourceIdentity,
} from "./market-data-source-identity.js"

const expected = {
  expectedProviderInstanceId: "binance-primary",
  expectedProviderType: "binance",
  expectedAccountId: "account-1",
  expectedEnvironment: "testnet",
}

function createBroker(overrides = {}) {
  return {
    providerInstanceId: "binance-primary",
    providerType: "binance",
    accountId: "account-1",
    environment: "testnet",
    ...overrides,
  }
}

test("market-data source identity is resolved and frozen against the selected route", () => {
  const identity = resolveMarketDataSourceIdentity({
    broker: createBroker(),
    ...expected,
  })

  assert.deepEqual(identity, {
    providerInstanceId: "binance-primary",
    providerType: "binance",
    accountId: "account-1",
    environment: "testnet",
  })
  assert.equal(Object.isFrozen(identity), true)
})

test("market-data source identity rejects provider, account and environment mismatches", () => {
  assert.throws(
    () => resolveMarketDataSourceIdentity({
      broker: createBroker({ providerType: "bitunix" }),
      ...expected,
    }),
    /expected providerType/,
  )
  assert.throws(
    () => resolveMarketDataSourceIdentity({
      broker: createBroker({ accountId: "other" }),
      ...expected,
    }),
    /account identity/,
  )
  assert.throws(
    () => resolveMarketDataSourceIdentity({
      broker: createBroker({ environment: "sandbox" }),
      ...expected,
    }),
    /expected environment testnet/,
  )
  assert.throws(
    () => resolveMarketDataSourceIdentity({
      broker: createBroker({ environment: "sandbox" }),
      expectedProviderInstanceId: expected.expectedProviderInstanceId,
      expectedProviderType: expected.expectedProviderType,
      expectedAccountId: expected.expectedAccountId,
    }),
    /LIVE or TESTNET/,
  )
})

test("market-data source identity remains absent only when neither route nor broker identifies it", () => {
  assert.equal(
    resolveMarketDataSourceIdentity({ broker: {} }),
    undefined,
  )
  assert.throws(
    () => resolveMarketDataSourceIdentity({
      broker: { providerType: "binance" },
    }),
    /providerInstanceId/,
  )
})

test("market-data events inherit source identity and reject conflicting event metadata", () => {
  const identity = resolveMarketDataSourceIdentity({
    broker: createBroker(),
    ...expected,
  })
  const event = attachMarketDataSourceIdentity({
    event: { symbol: "BTCUSDT" },
    sourceIdentity: identity,
  })

  assert.deepEqual(event, {
    symbol: "BTCUSDT",
    ...identity,
  })
  assert.equal(Object.isFrozen(event), true)
  assert.throws(
    () => attachMarketDataSourceIdentity({
      event: { providerType: "bitunix" },
      sourceIdentity: identity,
    }),
    /does not match/,
  )

  const unchanged = { symbol: "ETHUSDT" }
  assert.equal(
    attachMarketDataSourceIdentity({
      event: unchanged,
      sourceIdentity: undefined,
    }),
    unchanged,
  )
})
