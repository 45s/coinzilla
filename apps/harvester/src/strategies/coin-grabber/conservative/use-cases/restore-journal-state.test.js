import assert from "node:assert/strict"
import test from "node:test"
import { createConservativeTrailingBuySymbols } from "./restore-journal-state.js"

test("restores trailing-BUY eligibility only when no later BUY followed cycle completion", () => {
  const symbols = createConservativeTrailingBuySymbols({
    completedCycleSequenceBySymbol: new Map([["ADAUSDT", 10], ["DOGEUSDT", 20], ["LINKUSDT", 30]]),
    trailingBuySequenceBySymbol: new Map([["ADAUSDT", 9], ["DOGEUSDT", 20], ["LINKUSDT", 31]]),
  })
  assert.deepEqual([...symbols], ["ADAUSDT"])
})
