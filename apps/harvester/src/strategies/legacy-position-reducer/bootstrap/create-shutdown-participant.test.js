import assert from "node:assert/strict"
import { test as nodeTest } from "node:test"

import { StrategyId } from "../../../shared/domain/strategy-ids.js"
import { createLegacyPositionReducerShutdownParticipant } from "./create-shutdown-participant.js"

nodeTest("registers LPR ownership and proves covered resting SELLs before process shutdown", async () => {
  const calls = []
  const participant = createLegacyPositionReducerShutdownParticipant({
    engine: {
      getLegacyPositionReducerShutdownSymbols: () => ["ADAUSDT"],
      auditLegacyPositionReducerShutdownSellCoverage: async (options) => {
        calls.push(options)
        return {
          ok: true,
          data: {
            covered: true,
            symbols: [{
              symbol: "ADAUSDT",
              covered: true,
              activeSellCount: 1,
            }],
          },
        }
      },
    },
  })

  assert.equal(participant.strategyId, StrategyId.LEGACY_POSITION_REDUCER)
  assert.equal(participant.isSafeToShutdown(), false, "LPR must not be safe before its sell coverage audit runs.")
  await participant.beginShutdown()
  const result = await participant.waitUntilSafe()

  assert.equal(result.ok, true)
  assert.equal(participant.isSafeToShutdown(), true)
  assert.equal(participant.getSafetySnapshot().status, "SAFE_TO_SHUTDOWN")
  assert.equal(calls.length, 1)
  assert.deepEqual(calls[0].symbols, ["ADAUSDT"])
})

nodeTest("keeps LPR shutdown incomplete when Recovery SELL coverage is not proven", async () => {
  const participant = createLegacyPositionReducerShutdownParticipant({
    engine: {
      getLegacyPositionReducerShutdownSymbols: () => ["ADAUSDT"],
      auditLegacyPositionReducerShutdownSellCoverage: async () => ({
        ok: false,
        errors: [Object.assign(new Error("LPR sell plan mismatch"), {
          code: "LEGACY_POSITION_REDUCER_SHUTDOWN_SELL_COVERAGE_UNVERIFIED",
        })],
        data: {
          covered: false,
          symbols: [{
            symbol: "ADAUSDT",
            covered: false,
          }],
        },
      }),
    },
  })

  const result = await participant.waitUntilSafe()

  assert.equal(result.ok, false)
  assert.equal(result.errors[0].code, "RECOVERY_SELL_COVERAGE_UNVERIFIED")
  assert.equal(participant.isSafeToShutdown(), false)
  assert.equal(participant.getSafetySnapshot().markets[0].status, "UNSAFE")
})

nodeTest("is safe without registration when no LPR markets are enabled", async () => {
  const participant = createLegacyPositionReducerShutdownParticipant({
    engine: {
      getLegacyPositionReducerShutdownSymbols: () => [],
      auditLegacyPositionReducerShutdownSellCoverage: async () => {
        throw new Error("An empty LPR scope must not invoke an audit")
      },
    },
  })

  const result = await participant.waitUntilSafe()

  assert.equal(result.ok, true)
  assert.equal(participant.isSafeToShutdown(), true)
  assert.deepEqual(participant.getSafetySnapshot().markets, [])
})
