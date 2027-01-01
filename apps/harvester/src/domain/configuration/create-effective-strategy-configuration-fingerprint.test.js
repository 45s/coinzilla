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

test("effective configuration supports an API-only deployment with no enabled strategy markets", () => {
  const result = createEffectiveHarvesterConfigurationFingerprint({
    strategies: {
      conservative: {
        enabled: false,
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
    },
  })

  assert.deepEqual(result.enabledMarkets, [])
  assert.match(result.fingerprint, /^[a-f0-9]{64}$/)
})
