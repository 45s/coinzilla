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

test("includes configured strategy pairs when the legacy strategy record omits its optional enabled flag", () => {
  const result = createEffectiveHarvesterConfigurationFingerprint({
    strategies: {
      conservative: {
        pairs: {
          ADAUSDT: { enabled: true },
        },
      },
    },
  })

  assert.deepEqual(result.enabledMarkets, ["ADAUSDT"])
})
