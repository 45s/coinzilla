import assert from "node:assert/strict"
import test from "node:test"
import { compareDecimal } from "@coinzilla/utils"
import { AGGRESSIVE_MODES, resolveAggressiveMode } from "./resolve-aggressive-mode.js"

test("keeps grid mode at exactly half of the configured investment budget", () => {
  const result = resolveAggressiveMode({
    activeBuyCostBasis: "50",
    investmentBudget: 100,
  })

  assert.equal(result.mode, AGGRESSIVE_MODES.GRID,
    "the recovery threshold is strictly greater than 50%, not greater than or equal")
  assert.equal(compareDecimal({
    left: result.threshold,
    right: "50",
  }), 0,
  "the threshold is exactly half of the configured quote budget")
  assert.equal(result.enteredRecovery, false,
    "the strategy must not enter recovery at the exact boundary")
})

test("enters recovery when confirmed active BUY cost basis exceeds half the budget", () => {
  const result = resolveAggressiveMode({
    activeBuyCostBasis: "50.0001",
    investmentBudget: "100",
  })

  assert.equal(result.mode, AGGRESSIVE_MODES.RECOVERY,
    "confirmed BUY cost above half the budget must enter recovery")
  assert.equal(result.enteredRecovery, true,
    "the transition must be observable to the application lifecycle")
})

test("does not leave recovery when market valuation or current cost basis falls", () => {
  const result = resolveAggressiveMode({
    currentMode: AGGRESSIVE_MODES.RECOVERY,
    activeBuyCostBasis: "10",
    investmentBudget: 100,
    recoveryCycleCompleted: false,
  })

  assert.equal(result.mode, AGGRESSIVE_MODES.RECOVERY,
    "recovery remains sticky until the recovery workflow confirms completion")
  assert.equal(result.resumedGrid, false,
    "a falling cost basis alone cannot resume grid mode")
})

test("resumes grid only after the recovery cycle is authoritatively completed", () => {
  const result = resolveAggressiveMode({
    currentMode: AGGRESSIVE_MODES.RECOVERY,
    activeBuyCostBasis: "0",
    investmentBudget: 100,
    recoveryCycleCompleted: true,
  })

  assert.equal(result.mode, AGGRESSIVE_MODES.GRID,
    "a completed recovery cycle returns the strategy to grid mode")
  assert.equal(result.resumedGrid, true,
    "the completed recovery transition must be observable")
})

test("rejects invalid modes and invalid budget or cost-basis inputs", () => {
  assert.throws(
    () => resolveAggressiveMode({
      currentMode: "UNKNOWN",
      activeBuyCostBasis: "0",
      investmentBudget: 100,
    }),
    /must be GRID or RECOVERY/,
    "unknown modes must never be interpreted as a trading mode",
  )
  assert.throws(
    () => resolveAggressiveMode({
      activeBuyCostBasis: "-1",
      investmentBudget: 100,
    }),
    /cannot be negative/,
    "negative active BUY cost basis must be rejected",
  )
  assert.throws(
    () => resolveAggressiveMode({
      activeBuyCostBasis: "0",
      investmentBudget: 0,
    }),
    /must be greater than zero/,
    "a zero investment budget cannot define a recovery threshold",
  )
})
