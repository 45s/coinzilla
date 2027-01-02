import assert from "node:assert/strict"
import test from "node:test"

import { createEffectiveHarvesterConfigurationFingerprint } from "./create-effective-strategy-configuration-fingerprint.js"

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
