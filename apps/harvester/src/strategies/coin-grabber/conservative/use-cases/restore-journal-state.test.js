import assert from "node:assert/strict"
import test from "node:test"
import {
  createConservativeTrailingBuySymbols,
  replayConservativeRecoveryCycle,
} from "./restore-journal-state.js"

test("restores trailing-buy eligibility only when a cycle completed after the last BUY", () => {
  const result = createConservativeTrailingBuySymbols({
    completedCycleSequenceBySymbol: new Map([["ADAUSDT", 4], ["DOGEUSDT", 2]]),
    trailingBuySequenceBySymbol: new Map([["ADAUSDT", 3], ["DOGEUSDT", 2]]),
  })

  assert.deepEqual([...result], ["ADAUSDT"])
})

test("fails closed when recovery-cycle replay has no canonical ledger and Position", () => {
  const state = {
    recoveryLedgers: new Map(),
    portfolio: { getPosition: () => undefined },
  }

  assert.throws(
    () => replayConservativeRecoveryCycle({
      item: {
        marketId: "market-ada",
        symbol: "ADAUSDT",
      },
      sequence: 4,
      market: {
        id: "market-ada",
        symbol: "ADAUSDT",
      },
      state,
    }),
    /no replayed Position and RecoveryLedger/,
  )
})
