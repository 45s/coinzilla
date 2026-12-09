import assert from "node:assert/strict"
import test from "node:test"

import { BitunixFuturesConfig } from "./bitunix-futures-config.js"

const credentials = {
  apiKey: "bitunix-futures-config-test-key",
  apiSecret: "bitunix-futures-config-test-secret",
  tradingMode: "live",
}

test("Bitunix Futures configuration rejects unknown provider options instead of silently ignoring typos", () => {
  assert.throws(
    () => new BitunixFuturesConfig({
      ...credentials,
      requestTimout: 2_000,
    }),
    /unsupported option.*requestTimout/i,
  )
})

test("Bitunix Futures configuration rejects non-object constructor inputs", () => {
  for (const input of [null, [], "live"]) {
    assert.throws(
      () => new BitunixFuturesConfig(input),
      /configuration input must be an object/i,
    )
  }
})

test("Bitunix Futures configuration defaults position mutations to disabled and accepts explicit opt-in", () => {
  const defaults = new BitunixFuturesConfig(credentials)
  assert.equal(defaults.allowLivePositionMutations, false)

  const config = new BitunixFuturesConfig({
    ...credentials,
    allowLivePositionMutations: true,
  })
  assert.equal(config.allowLivePositionMutations, true)

  assert.throws(
    () => new BitunixFuturesConfig({
      ...credentials,
      allowLivePositionMutations: "true",
    }),
    /allowLivePositionMutations must be a boolean/i,
  )
})

test("Bitunix Futures configuration accepts its documented options", () => {
  const config = new BitunixFuturesConfig({
    ...credentials,
    requestTimeout: 5_000,
    allowLiveOrderMutations: false,
    allowLiveAccountMutations: false,
    allowLivePositionMutations: false,
  })

  assert.equal(config.requestTimeout, 5_000)
  assert.equal(config.allowLiveOrderMutations, false)
  assert.equal(config.allowLiveAccountMutations, false)
  assert.equal(config.allowLivePositionMutations, false)
})


test("Bitunix Futures configuration accepts a stable non-secret UID rate-limit scope and rejects blank scopes", () => {
  const config = new BitunixFuturesConfig({
    ...credentials,
    rateLimitScope: " bitunix-uid-scope-42 ",
  })

  assert.equal(config.rateLimitScope, "bitunix-uid-scope-42", "the configured UID scope must be normalized once and retained for rate-limit coordination")
  assert.throws(
    () => new BitunixFuturesConfig({
      ...credentials,
      rateLimitScope: "   ",
    }),
    /rateLimitScope must not be blank/i,
    "blank rate-limit scopes must not silently fall back to an API-key scope",
  )
  assert.throws(
    () => new BitunixFuturesConfig({
      ...credentials,
      rateLimitScope: 42,
    }),
    /rateLimitScope must be a non-empty string/i,
    "rate-limit scopes must be explicit strings rather than coerced identifiers",
  )
})
