import assert from "node:assert/strict"
import test from "node:test"
import {
  createConservativeTrailingBuySymbols,
  replayConservativeRecoveryCycle,
} from "./restore-journal-state.js"

test("restores trailing-buy eligibility only when a cycle completed after the last BUY", () => {
  const symbols = createConservativeTrailingBuySymbols({
    completedCycleSequenceBySymbol: new Map([
      ["ADAUSDT", 10],
      ["DOGEUSDT", 20],
      ["LINKUSDT", 30],
    ]),
    trailingBuySequenceBySymbol: new Map([
      ["ADAUSDT", 9],
      ["DOGEUSDT", 20],
      ["LINKUSDT", 31],
    ]),
  })
  assert.deepEqual([...symbols], ["ADAUSDT"])
})

test("fails closed when recovery-cycle replay has no canonical ledger and Position", () => {
  assert.throws(
    () => replayConservativeRecoveryCycle({
      item: {
        marketId: "binance:ADAUSDT",
        symbol: "ADAUSDT",
      },
      sequence: 10,
      market: {
        id: "binance:ADAUSDT",
      },
      state: {
        recoveryLedgers: new Map(),
        portfolio: {
          getPosition: () => undefined,
        },
      },
    }),
    /Position and RecoveryLedger/,
  )
})
