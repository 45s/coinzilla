import assert from "node:assert/strict"
import test from "node:test"

import {
  createEffectiveHarvesterConfigurationFingerprint,
  createEffectiveStrategyConfigurationFingerprint,
} from "./create-effective-strategy-configuration-fingerprint.js"

test("effective market evidence excludes every market owned by a disabled strategy", () => {
  const result = createEffectiveHarvesterConfigurationFingerprint({
    strategies: {
      conservative: {
        enabled: true,
        pairs: {
          ADAUSDT: { enabled: true },
        },
      },
      lpr: {
        enabled: false,
        pairs: {
          LINEAUSDT: { enabled: true },
        },
      },
      grid: {
        enabled: false,
        pairs: {
          HYPEUSDT: { enabled: true },
        },
      },
    },
  })

  assert.deepEqual(result.enabledMarkets, ["ADAUSDT"])
})

test("rejects configured strategy records without an explicit enabled flag", () => {
  assert.throws(
    () => createEffectiveHarvesterConfigurationFingerprint({
      strategies: {
        conservative: {
          pairs: {
            ADAUSDT: { enabled: true },
          },
        },
      },
    }),
    (error) => error.code === "HARVESTER_EFFECTIVE_CONFIGURATION_INVALID" &&
      error.context.configPath === "strategies" &&
      error.context.expected.includes("enabled flag"),
  )
})

function createValidStrategy(overrides = {}) {
  return {
    enabled: true,
    pairs: {
      ADAUSDT: {
        enabled: true,
        investmentLimit: "100",
      },
    },
    settings: {
      tags: ["conservative", "spot"],
      limits: {
        minimum: 1,
        maximum: 2,
      },
      note: null,
    },
    ...overrides,
  }
}

test("creates deterministic fingerprints and sorted enabled-market evidence", () => {
  const first = createEffectiveStrategyConfigurationFingerprint({
    strategyName: "Coin Grabber",
    strategy: createValidStrategy({
      pairs: {
        BTCUSDT: { enabled: true },
        ADAUSDT: { enabled: true },
      },
    }),
  })
  const second = createEffectiveStrategyConfigurationFingerprint({
    strategyName: "Coin Grabber",
    strategy: createValidStrategy({
      pairs: {
        ADAUSDT: { enabled: true },
        BTCUSDT: { enabled: true },
      },
    }),
  })

  assert.equal(first.fingerprint, second.fingerprint)
  assert.match(first.fingerprint, /^[a-f0-9]{64}$/)
  assert.deepEqual(first.enabledMarkets, ["ADAUSDT", "BTCUSDT"])
})

test("rejects missing or blank strategy names and invalid strategy objects", () => {
  for (const input of [
    { strategy: createValidStrategy() },
    {
      strategyName: " ",
      strategy: createValidStrategy(),
    },
    {
      strategyName: "CG",
      strategy: null,
    },
    {
      strategyName: "CG",
      strategy: [],
    },
  ]) {
    assert.throws(
      () => createEffectiveStrategyConfigurationFingerprint(input),
      (error) => error.code === "HARVESTER_EFFECTIVE_CONFIGURATION_INVALID",
    )
  }
})

test("rejects non-plain objects and secret-bearing strategy settings", () => {
  for (const strategy of [
    createValidStrategy({ metadata: new Date("2027-01-01T00:00:00.000Z") }),
    createValidStrategy({ apiKey: "never-record-this" }),
  ]) {
    assert.throws(
      () => createEffectiveStrategyConfigurationFingerprint({
        strategyName: "CG",
        strategy,
      }),
      (error) => error.code === "HARVESTER_EFFECTIVE_CONFIGURATION_INVALID",
    )
  }
})

test("rejects non-finite and non-JSON-compatible strategy settings", () => {
  for (const value of [Number.NaN, Number.POSITIVE_INFINITY, undefined, () => {}, Symbol("secret"), 1n]) {
    assert.throws(
      () => createEffectiveStrategyConfigurationFingerprint({
        strategyName: "CG",
        strategy: createValidStrategy({ invalidSetting: value }),
      }),
      (error) => error.code === "HARVESTER_EFFECTIVE_CONFIGURATION_INVALID",
    )
  }
})

test("rejects invalid market-pair maps and invalid market entries", () => {
  const invalidStrategies = [
    createValidStrategy({ pairs: [] }),
    createValidStrategy({ pairs: { " ": { enabled: true } } }),
    createValidStrategy({ pairs: { ADAUSDT: [] } }),
    createValidStrategy({ pairs: { ADAUSDT: { enabled: "true" } } }),
    createValidStrategy({ pairs: { ADAUSDT: { enabled: false } } }),
  ]

  for (const strategy of invalidStrategies) {
    assert.throws(
      () => createEffectiveStrategyConfigurationFingerprint({
        strategyName: "CG",
        strategy,
      }),
      (error) => error.code === "HARVESTER_EFFECTIVE_CONFIGURATION_INVALID",
    )
  }
})

test("rejects missing and empty effective Harvester strategy maps", () => {
  for (const strategies of [undefined, {}]) {
    assert.throws(
      () => createEffectiveHarvesterConfigurationFingerprint({ strategies }),
      (error) => error.code === "HARVESTER_EFFECTIVE_CONFIGURATION_INVALID",
    )
  }
})

test("rejects malformed effective strategy records and market-pair maps", () => {
  const invalidStrategies = [
    { conservative: null },
    { conservative: { enabled: true } },
    {
      conservative: {
        enabled: true,
        pairs: [],
      },
    },
    {
      conservative: {
        enabled: "true",
        pairs: {
          ADAUSDT: { enabled: true },
        },
      },
    },
    {
      conservative: {
        enabled: true,
        pairs: {
          ADAUSDT: { enabled: "true" },
        },
      },
    },
  ]

  for (const strategies of invalidStrategies) {
    assert.throws(
      () => createEffectiveHarvesterConfigurationFingerprint({ strategies }),
      (error) => error.code === "HARVESTER_EFFECTIVE_CONFIGURATION_INVALID",
    )
  }
})

test("fails closed when all configured strategies or markets are disabled", () => {
  assert.throws(
    () => createEffectiveHarvesterConfigurationFingerprint({
      strategies: {
        conservative: {
          enabled: false,
          pairs: { ADAUSDT: { enabled: true } },
        },
      },
    }),
    (error) => error.code === "HARVESTER_EFFECTIVE_CONFIGURATION_INVALID",
  )
  assert.throws(
    () => createEffectiveHarvesterConfigurationFingerprint({
      strategies: {
        conservative: {
          enabled: true,
          pairs: { ADAUSDT: { enabled: false } },
        },
      },
    }),
    (error) => error.code === "HARVESTER_EFFECTIVE_CONFIGURATION_INVALID",
  )
})

test("merges duplicate markets across enabled strategies without losing an enabled owner", () => {
  const result = createEffectiveHarvesterConfigurationFingerprint({
    strategies: {
      conservative: {
        enabled: true,
        pairs: { ADAUSDT: { enabled: false } },
      },
      lpr: {
        enabled: true,
        pairs: { ADAUSDT: { enabled: true } },
      },
      grid: {
        enabled: true,
        pairs: { ADAUSDT: { enabled: false } },
      },
    },
  })

  assert.deepEqual(result.enabledMarkets, ["ADAUSDT"])
})
